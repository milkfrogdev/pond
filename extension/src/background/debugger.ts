import type { ManagedTabInfo, PondSettings } from "../shared/protocol";
import { installPondPageRuntime, POND_RT_VERSION, type PondPageRuntime } from "./page-runtime";

const BLOCKED_SCHEMES = [
  "chrome://",
  "chrome-extension://",
  "chrome-untrusted://",
  "chrome-search://",
  "edge://",
  "devtools://",
  "file://",
  "filesystem:",
  "view-source:",
  "about:config",
];

const RESTRICTED_STORE_HOSTS = [
  "chromewebstore.google.com",
  "chrome.google.com/webstore",
  "microsoftedge.microsoft.com/addons",
];

const SESSION_STATE_KEY = "pond_hub_state_v1";
const RUNTIME_INSTALL_EXPR = `(${installPondPageRuntime.toString()})(${POND_RT_VERSION})`;

export function isUrlAllowed(url: string): boolean {
  const lower = url.trim().toLowerCase();
  return !BLOCKED_SCHEMES.some((prefix) => lower.startsWith(prefix));
}

export function isRestrictedWebStoreUrl(url: string): boolean {
  const lower = url.trim().toLowerCase();
  return RESTRICTED_STORE_HOSTS.some((marker) => lower.includes(marker));
}

export function isPondGroupTitle(title?: string): boolean {
  if (!title) return false;
  return title === "Pond" || /^Pond \d+$/.test(title);
}

export function formatPondGroupTitle(count: number): string {
  return count > 0 ? `Pond ${count}` : "Pond";
}

export interface DialogPolicy {
  accept: boolean;
  promptText?: string;
}

export interface DialogRecord {
  type: string;
  message: string;
  defaultPrompt: string;
  url: string;
  accepted: boolean;
  promptText?: string;
  timestamp: number;
}

export interface OpenedChildTab {
  tabId: number;
  url: string;
  title: string;
  session: string;
}

export type WaitUntilMode = "domcontentloaded" | "load" | "networkidle" | "commit";
export type CompositorState = "unknown" | "active" | "suspended";

interface InternalTabRecord {
  tabId: number;
  session: string;
  adopted: boolean;
  attached: boolean;
  handoffActive: boolean;
  grouped: boolean;
  lastUsedAt: number;
}

interface PersistedHubState {
  tabs: Array<{
    tabId: number;
    session: string;
    adopted: boolean;
    handoffActive: boolean;
    grouped?: boolean;
    lastUsedAt: number;
  }>;
  groupIds: Array<[number, number]>;
}

interface IsolatedWorldEntry {
  frameId: string;
  contextId: number;
}

interface NavTracker {
  epoch: number;
  domContentEpoch: number;
  loadEpoch: number;
  mainFrameId?: string;
  lastNavigatedUrl?: string;
  inFlightRequests: Set<string>;
  networkRefCount: number;
  waiters: Set<() => void>;
}

interface CdpEvalResponse {
  result?: {
    type?: string;
    value?: unknown;
    objectId?: string;
    description?: string;
  };
  exceptionDetails?: {
    text?: string;
    exception?: { description?: string; value?: unknown };
  };
}

export class DebuggerHub {
  private tabsById = new Map<number, InternalTabRecord>();
  private sessionTabId = new Map<string, number>();
  private groupIdsByWindow = new Map<number, number>();
  private groupLocksByWindow = new Map<number, Promise<void>>();
  private keepFirstTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private recountTimer: ReturnType<typeof setTimeout> | undefined;
  private persistTimer: ReturnType<typeof setTimeout> | undefined;
  private closingTabIds = new Set<number>();

  // Per-tab / per-session coalescing locks prevent race conditions under concurrency.
  private attachLocks = new Map<number, Promise<void>>();
  private isolatedContextLocks = new Map<number, Promise<number>>();
  private sessionCreateLocks = new Map<string, Promise<number>>();

  private isolatedContexts = new Map<number, IsolatedWorldEntry>();
  private runtimeInstalledCtx = new Map<number, number>();
  private compositorStates = new Map<number, CompositorState>();
  private navTrackers = new Map<number, NavTracker>();

  private nextDialogPolicy = new Map<number, DialogPolicy>();
  private lastDialogByTab = new Map<number, DialogRecord>();
  private openedChildrenByOpener = new Map<number, number[]>();
  private childTabWaiters = new Map<number, Set<() => void>>();

  private settings: PondSettings;
  private hydratePromise: Promise<void> | null = null;

  constructor(settings: PondSettings) {
    this.settings = settings;
  }

  updateSettings(next: PondSettings): void {
    this.settings = next;
  }

  getSettings(): PondSettings {
    return this.settings;
  }

  async ensureHydrated(): Promise<void> {
    if (!this.hydratePromise) {
      this.hydratePromise = this.hydrateFromSessionStorage();
    }
    await this.hydratePromise;
  }

  private async hydrateFromSessionStorage(): Promise<void> {
    if (typeof chrome === "undefined" || !chrome.storage?.session) return;
    try {
      const data = await chrome.storage.session.get(SESSION_STATE_KEY);
      const saved = data[SESSION_STATE_KEY] as PersistedHubState | undefined;
      if (!saved) return;

      for (const [winId, grpId] of saved.groupIds || []) {
        this.groupIdsByWindow.set(winId, grpId);
      }

      // Parallelize tab liveness queries instead of serializing N roundtrips
      const records = saved.tabs || [];
      await Promise.all(
        records.map(async (rec) => {
          try {
            const info = await chrome.tabs.get(rec.tabId);
            if (info.id !== undefined) {
              this.tabsById.set(rec.tabId, {
                tabId: rec.tabId,
                session: rec.session,
                adopted: rec.adopted,
                attached: false,
                handoffActive: rec.handoffActive,
                grouped:
                  rec.grouped ??
                  (info.groupId !== undefined &&
                    chrome.tabGroups !== undefined &&
                    info.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE),
                lastUsedAt: rec.lastUsedAt,
              });
              if (!this.sessionTabId.has(rec.session)) {
                this.sessionTabId.set(rec.session, rec.tabId);
              }
            }
          } catch {
            // Tab was closed while SW was suspended
          }
        }),
      );
      this.schedulePersistSessionState();
    } catch {
      // Non-fatal: start fresh in memory
    }
  }

  private schedulePersistSessionState(): void {
    if (typeof chrome === "undefined" || !chrome.storage?.session) return;
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined;
      void this.persistSessionStateNow();
    }, 120);
  }

  private async persistSessionStateNow(): Promise<void> {
    if (typeof chrome === "undefined" || !chrome.storage?.session) return;
    try {
      const payload: PersistedHubState = {
        tabs: Array.from(this.tabsById.values()).map((t) => ({
          tabId: t.tabId,
          session: t.session,
          adopted: t.adopted,
          handoffActive: t.handoffActive,
          grouped: t.grouped,
          lastUsedAt: t.lastUsedAt,
        })),
        groupIds: Array.from(this.groupIdsByWindow.entries()),
      };
      await chrome.storage.session.set({ [SESSION_STATE_KEY]: payload });
    } catch {
      // Best-effort persistence
    }
  }

  getTabIdForSession(session: string): number | undefined {
    return this.sessionTabId.get(session);
  }

  setHandoffActive(tabId: number, active: boolean): void {
    const rec = this.tabsById.get(tabId);
    if (rec) {
      rec.handoffActive = active;
      rec.lastUsedAt = Date.now();
      this.schedulePersistSessionState();
    }
  }

  touchTab(tabId: number): void {
    const rec = this.tabsById.get(tabId);
    if (rec) {
      rec.lastUsedAt = Date.now();
    }
  }

  getCompositorState(tabId: number): CompositorState {
    return this.compositorStates.get(tabId) ?? "unknown";
  }

  markCompositorActive(tabId: number): void {
    this.compositorStates.set(tabId, "active");
  }

  markCompositorSuspended(tabId: number): void {
    this.compositorStates.set(tabId, "suspended");
  }

  invalidateIsolatedContext(tabId: number): void {
    this.isolatedContexts.delete(tabId);
    this.runtimeInstalledCtx.delete(tabId);
  }

  invalidateTabFrameState(tabId: number): void {
    this.isolatedContexts.delete(tabId);
    this.runtimeInstalledCtx.delete(tabId);
  }

  // ---------- Event-Driven Navigation & Network Tracker ----------
  private getOrCreateNavTracker(tabId: number): NavTracker {
    let nav = this.navTrackers.get(tabId);
    if (!nav) {
      nav = {
        epoch: 0,
        domContentEpoch: 0,
        loadEpoch: 0,
        inFlightRequests: new Set<string>(),
        networkRefCount: 0,
        waiters: new Set<() => void>(),
      };
      this.navTrackers.set(tabId, nav);
    }
    return nav;
  }

  private notifyNavWaiters(nav: NavTracker): void {
    for (const cb of nav.waiters) {
      cb();
    }
  }

  getNavEpoch(tabId: number): number {
    return this.getOrCreateNavTracker(tabId).epoch;
  }

  handleDebuggerEvent(
    tabId: number,
    method: string,
    params: Record<string, unknown>,
  ): void {
    if (method === "Page.javascriptDialogOpening") {
      void this.handleJavaScriptDialogOpening(
        tabId,
        params as { type?: string; message?: string; defaultPrompt?: string; url?: string },
      );
      return;
    }

    const nav = this.getOrCreateNavTracker(tabId);

    if (method === "Page.frameStartedLoading") {
      const frameId = typeof params.frameId === "string" ? params.frameId : undefined;
      if (!nav.mainFrameId || !frameId || frameId === nav.mainFrameId) {
        nav.epoch += 1;
        nav.inFlightRequests.clear();
        this.notifyNavWaiters(nav);
      }
      return;
    }

    if (method === "Page.frameNavigated") {
      const frame = params.frame as { id?: string; parentId?: string; url?: string } | undefined;
      if (frame && !frame.parentId) {
        this.invalidateIsolatedContext(tabId);
        if (frame.id) nav.mainFrameId = frame.id;
        if (frame.url) nav.lastNavigatedUrl = frame.url;
        if (nav.epoch === 0) nav.epoch = 1;
        this.notifyNavWaiters(nav);
      }
      return;
    }

    if (method === "Page.navigatedWithinDocument") {
      const url = typeof params.url === "string" ? params.url : undefined;
      if (url) nav.lastNavigatedUrl = url;
      nav.epoch += 1;
      nav.domContentEpoch = nav.epoch;
      nav.loadEpoch = nav.epoch;
      this.notifyNavWaiters(nav);
      return;
    }

    if (method === "Page.domContentEventFired") {
      if (nav.epoch === 0) nav.epoch = 1;
      nav.domContentEpoch = Math.max(nav.domContentEpoch, nav.epoch);
      this.notifyNavWaiters(nav);
      return;
    }

    if (method === "Page.loadEventFired") {
      if (nav.epoch === 0) nav.epoch = 1;
      nav.domContentEpoch = Math.max(nav.domContentEpoch, nav.epoch);
      nav.loadEpoch = Math.max(nav.loadEpoch, nav.epoch);
      this.notifyNavWaiters(nav);
      return;
    }

    if (method === "Network.requestWillBeSent") {
      const reqId = typeof params.requestId === "string" ? params.requestId : "";
      const rType = typeof params.type === "string" ? params.type : "";
      // Exclude persistent streaming transports that never finish
      if (reqId && rType !== "WebSocket" && rType !== "EventSource") {
        nav.inFlightRequests.add(reqId);
      }
      return;
    }

    if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
      const reqId = typeof params.requestId === "string" ? params.requestId : "";
      if (reqId && nav.inFlightRequests.delete(reqId) && nav.inFlightRequests.size === 0) {
        this.notifyNavWaiters(nav);
      }
    }
  }

  async enableNetworkTracking(tabId: number): Promise<() => Promise<void>> {
    const nav = this.getOrCreateNavTracker(tabId);
    nav.networkRefCount += 1;
    if (nav.networkRefCount === 1) {
      nav.inFlightRequests.clear();
      await this.sendCdp(tabId, "Network.enable", {}, 8_000).catch(() => {});
    }
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      nav.networkRefCount = Math.max(0, nav.networkRefCount - 1);
      if (nav.networkRefCount === 0) {
        nav.inFlightRequests.clear();
        await this.sendCdp(tabId, "Network.disable", {}, 5_000).catch(() => {});
      }
    };
  }

  async waitForNetworkIdle(
    tabId: number,
    timeoutMs = 15_000,
    quietMs = 400,
  ): Promise<void> {
    const release = await this.enableNetworkTracking(tabId);
    const nav = this.getOrCreateNavTracker(tabId);
    try {
      await new Promise<void>((resolve) => {
        let done = false;
        let quietTimer: ReturnType<typeof setTimeout> | undefined;
        let maxTimer: ReturnType<typeof setTimeout> | undefined;

        const finish = () => {
          if (done) return;
          done = true;
          nav.waiters.delete(onSignal);
          if (quietTimer) clearTimeout(quietTimer);
          if (maxTimer) clearTimeout(maxTimer);
          resolve();
        };

        const checkQuiet = () => {
          if (done) return;
          if (nav.inFlightRequests.size === 0) {
            if (!quietTimer) {
              quietTimer = setTimeout(() => {
                if (nav.inFlightRequests.size === 0) {
                  finish();
                } else {
                  quietTimer = undefined;
                }
              }, quietMs);
            }
          } else if (quietTimer) {
            clearTimeout(quietTimer);
            quietTimer = undefined;
          }
        };

        const onSignal = () => checkQuiet();
        nav.waiters.add(onSignal);
        maxTimer = setTimeout(finish, Math.max(500, timeoutMs));
        checkQuiet();
      });
    } finally {
      await release();
    }
  }

  async waitForNavigation(
    tabId: number,
    waitUntil: WaitUntilMode,
    startEpoch: number,
    prevUrl: string,
    isNewTab: boolean,
    timeoutMs = 30_000,
  ): Promise<void> {
    const nav = this.getOrCreateNavTracker(tabId);
    const deadline = Date.now() + Math.max(500, timeoutMs);
    const releaseNetwork =
      waitUntil === "networkidle" ? await this.enableNetworkTracking(tabId) : null;

    try {
      const baseWait: "commit" | "domcontentloaded" | "load" =
        waitUntil === "networkidle" ? "domcontentloaded" : waitUntil;

      await new Promise<void>((resolve) => {
        let done = false;
        let sawTransition = isNewTab;
        let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
        let maxTimer: ReturnType<typeof setTimeout> | undefined;
        let checkRunning = false;

        const finish = () => {
          if (done) return;
          done = true;
          nav.waiters.delete(onNavEvent);
          chrome.tabs.onUpdated.removeListener(onUpdated);
          if (fallbackTimer) clearTimeout(fallbackTimer);
          if (maxTimer) clearTimeout(maxTimer);
          resolve();
        };

        const checkCdpState = (): boolean => {
          if (nav.epoch > startEpoch) {
            sawTransition = true;
            if (baseWait === "commit") return true;
            if (baseWait === "domcontentloaded" && nav.domContentEpoch >= nav.epoch) return true;
            if (baseWait === "load" && nav.loadEpoch >= nav.epoch) return true;
          }
          return false;
        };

        const probeTab = async () => {
          if (done || checkRunning) return;
          if (checkCdpState()) {
            finish();
            return;
          }
          checkRunning = true;
          try {
            const info = await chrome.tabs.get(tabId);
            const curUrl = info.url || "";
            if (!curUrl || curUrl.startsWith("about:blank")) return;
            if (curUrl !== prevUrl) sawTransition = true;

            if (baseWait === "commit" && sawTransition) {
              finish();
              return;
            }
            if (info.status === "complete" && sawTransition) {
              finish();
              return;
            }
            if (baseWait === "domcontentloaded" && sawTransition) {
              const ready = await this.evalExpr<string>(
                tabId,
                "document.readyState",
                "MAIN",
                true,
                false,
                3_000,
              ).catch(() => "");
              if (ready === "interactive" || ready === "complete") {
                finish();
              }
            }
          } catch {
            // Tab transitioning
          } finally {
            checkRunning = false;
          }
        };

        const onNavEvent = () => {
          if (checkCdpState()) {
            finish();
          }
        };

        const onUpdated = (updatedId: number, changeInfo: chrome.tabs.TabChangeInfo) => {
          if (updatedId !== tabId) return;
          if (changeInfo.status === "loading" || (changeInfo.url && changeInfo.url !== prevUrl)) {
            sawTransition = true;
          }
          if (changeInfo.status === "complete" && sawTransition) {
            finish();
          } else if (baseWait === "commit" && sawTransition) {
            finish();
          }
        };

        nav.waiters.add(onNavEvent);
        chrome.tabs.onUpdated.addListener(onUpdated);
        maxTimer = setTimeout(finish, Math.max(500, deadline - Date.now()));

        // Safety fallback for fast/cached loads or same-hash no-op navigations that miss events
        let probeStep = 0;
        const probeDelays = isNewTab ? [25, 50, 90, 150, 220] : [50, 90, 150, 220];
        const scheduleProbe = () => {
          const delayMs = probeDelays[Math.min(probeStep, probeDelays.length - 1)];
          probeStep += 1;
          fallbackTimer = setTimeout(() => {
            if (done) return;
            if (!sawTransition && Date.now() - (deadline - timeoutMs) >= 650) {
              sawTransition = true;
            }
            void probeTab().then(() => {
              if (!done) scheduleProbe();
            });
          }, delayMs);
        };

        if (checkCdpState()) {
          finish();
          return;
        }
        if (isNewTab) {
          void probeTab();
        }
        scheduleProbe();
      });

      if (waitUntil === "networkidle") {
        const remaining = deadline - Date.now();
        if (remaining > 200) {
          await new Promise<void>((resolve) => {
            let done = false;
            let quietTimer: ReturnType<typeof setTimeout> | undefined;
            const finish = () => {
              if (done) return;
              done = true;
              nav.waiters.delete(check);
              if (quietTimer) clearTimeout(quietTimer);
              clearTimeout(capTimer);
              resolve();
            };
            const check = () => {
              if (done) return;
              if (nav.inFlightRequests.size === 0) {
                if (!quietTimer) {
                  quietTimer = setTimeout(() => {
                    if (nav.inFlightRequests.size === 0) finish();
                    else quietTimer = undefined;
                  }, 400);
                }
              } else if (quietTimer) {
                clearTimeout(quietTimer);
                quietTimer = undefined;
              }
            };
            nav.waiters.add(check);
            const capTimer = setTimeout(finish, Math.min(remaining, 12_000));
            check();
          });
        }
      }
    } finally {
      if (releaseNetwork) await releaseNetwork();
    }
  }

  // ---------- Dialogs ----------
  setNextDialogPolicy(tabId: number, policy: DialogPolicy): void {
    this.nextDialogPolicy.set(tabId, policy);
  }

  getLastDialog(tabId: number): DialogRecord | null {
    return this.lastDialogByTab.get(tabId) ?? null;
  }

  async handleJavaScriptDialogOpening(
    tabId: number,
    params: { type?: string; message?: string; defaultPrompt?: string; url?: string },
  ): Promise<void> {
    const policy = this.nextDialogPolicy.get(tabId) ?? { accept: true };
    this.nextDialogPolicy.delete(tabId);

    const record: DialogRecord = {
      type: String(params.type || "alert"),
      message: String(params.message || ""),
      defaultPrompt: String(params.defaultPrompt || ""),
      url: String(params.url || ""),
      accepted: policy.accept,
      promptText: policy.promptText,
      timestamp: Date.now(),
    };
    this.lastDialogByTab.set(tabId, record);

    const cdpParams: Record<string, unknown> = { accept: policy.accept };
    if (policy.accept && policy.promptText !== undefined) {
      cdpParams.promptText = policy.promptText;
    }
    try {
      await chrome.debugger.sendCommand({ tabId }, "Page.handleJavaScriptDialog", cdpParams);
    } catch {
      // Dialog may already have been closed by user or navigation
    }
  }

  // ---------- Tab Lifecycle Events ----------
  handleTabCreated(tab: chrome.tabs.Tab): void {
    if (tab.windowId !== undefined && this.groupIdsByWindow.has(tab.windowId)) {
      this.scheduleKeepGroupFirst(tab.windowId);
    }
    if (tab.id === undefined || tab.openerTabId === undefined) return;
    const parent = this.tabsById.get(tab.openerTabId);
    if (parent && !this.tabsById.has(tab.id)) {
      this.registerOpenedChild(tab.openerTabId, tab.id, tab.windowId, parent.session);
      return;
    }
    void this.ensureHydrated().then(() => {
      if (tab.windowId !== undefined && this.groupIdsByWindow.has(tab.windowId)) {
        this.scheduleKeepGroupFirst(tab.windowId);
      }
      if (tab.id === undefined || tab.openerTabId === undefined) return;
      const hydratedParent = this.tabsById.get(tab.openerTabId);
      if (!hydratedParent || this.tabsById.has(tab.id)) return;
      this.registerOpenedChild(tab.openerTabId, tab.id, tab.windowId, hydratedParent.session);
    });
  }

  handleTabAttached(windowId: number): void {
    void this.ensureHydrated().then(() => {
      if (this.groupIdsByWindow.has(windowId)) {
        this.scheduleKeepGroupFirst(windowId);
      }
    });
  }

  handleTabActivated(tabId: number, windowId: number): void {
    if (this.tabsById.has(tabId)) {
      this.compositorStates.set(tabId, "active");
    }
    void this.ensureHydrated().then(async () => {
      if (!this.settings.autoCollapseGroup || !chrome.tabGroups?.query) return;
      const activeTab = await chrome.tabs.get(tabId).catch(() => undefined);
      const activeGroupId = activeTab?.groupId;
      const groups = await this.findPondGroupsInWindow(windowId);
      for (const grp of groups) {
        if (grp.id === activeGroupId) continue;
        await this.collapseGroupUnlessActive(grp.id);
      }
    });
  }

  handleTabUpdated(tabId: number, changeInfo: chrome.tabs.TabChangeInfo): void {
    if (changeInfo.status === "loading") {
      this.invalidateIsolatedContext(tabId);
    }
    if (this.closingTabIds.has(tabId)) return;
    const rec = this.tabsById.get(tabId);
    if (!rec || rec.adopted) return;
    const pinnedByUser = changeInfo.pinned === true;
    const ungroupedByUser =
      rec.grouped &&
      changeInfo.groupId !== undefined &&
      chrome.tabGroups !== undefined &&
      changeInfo.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE;
    if (pinnedByUser || ungroupedByUser) {
      rec.adopted = true;
      if (ungroupedByUser) {
        rec.grouped = false;
      }
      this.schedulePersistSessionState();
      this.scheduleRecountGroups();
    }
  }

  handleTabGroupRemoved(groupId: number): void {
    let changed = false;
    for (const [winId, gid] of this.groupIdsByWindow.entries()) {
      if (gid === groupId) {
        this.groupIdsByWindow.delete(winId);
        changed = true;
      }
    }
    if (changed) {
      this.schedulePersistSessionState();
    }
  }

  handleBrowserStartup(): void {
    this.groupIdsByWindow.clear();
    this.schedulePersistSessionState();
  }

  registerOpenedChild(
    openerTabId: number,
    childTabId: number,
    windowId: number | undefined,
    session: string,
  ): void {
    if (!this.tabsById.has(childTabId)) {
      this.tabsById.set(childTabId, {
        tabId: childTabId,
        session,
        adopted: false,
        attached: false,
        handoffActive: false,
        grouped: false,
        lastUsedAt: Date.now(),
      });
    }
    const list = this.openedChildrenByOpener.get(openerTabId) ?? [];
    if (!list.includes(childTabId)) {
      list.push(childTabId);
      if (list.length > 10) list.shift();
      this.openedChildrenByOpener.set(openerTabId, list);
    }
    const waiters = this.childTabWaiters.get(openerTabId);
    if (waiters) {
      for (const cb of waiters) cb();
    }
    void chrome.tabs.update(childTabId, { autoDiscardable: false }).catch(() => {});
    void this.placeInGroup(childTabId, windowId);
    this.schedulePersistSessionState();
  }

  async waitForChildTab(openerTabId: number, timeoutMs: number): Promise<boolean> {
    if ((this.openedChildrenByOpener.get(openerTabId)?.length ?? 0) > 0) {
      return true;
    }
    if (timeoutMs <= 0) return false;
    return new Promise<boolean>((resolve) => {
      let done = false;
      let set = this.childTabWaiters.get(openerTabId);
      if (!set) {
        set = new Set();
        this.childTabWaiters.set(openerTabId, set);
      }
      const onChild = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        set?.delete(onChild);
        resolve(true);
      };
      set.add(onChild);
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        set?.delete(onChild);
        resolve((this.openedChildrenByOpener.get(openerTabId)?.length ?? 0) > 0);
      }, timeoutMs);
    });
  }

  getSessionForTab(tabId: number): string {
    return this.tabsById.get(tabId)?.session || "default";
  }

  clearOpenedChildren(openerTabId: number): void {
    this.openedChildrenByOpener.delete(openerTabId);
  }

  async drainOpenedChildren(openerTabId: number): Promise<OpenedChildTab[]> {
    const ids = this.openedChildrenByOpener.get(openerTabId) ?? [];
    this.openedChildrenByOpener.delete(openerTabId);
    if (ids.length === 0) return [];
    const results = await Promise.all(
      ids.map(async (id): Promise<OpenedChildTab | null> => {
        try {
          const info = await chrome.tabs.get(id);
          const rec = this.tabsById.get(id);
          return {
            tabId: id,
            url: info.url || info.pendingUrl || "",
            title: info.title || "",
            session: rec?.session || "default",
          };
        } catch {
          return null;
        }
      }),
    );
    return results.filter((x): x is OpenedChildTab => x !== null);
  }

  // ---------- Tab & Session Creation (Coalesced) ----------
  async ensureSessionTab(session: string, initialUrl?: string): Promise<number> {
    await this.ensureHydrated();
    const existingId = this.sessionTabId.get(session);
    if (existingId !== undefined) {
      try {
        const info = await chrome.tabs.get(existingId);
        if (info.id !== undefined) {
          await this.attach(existingId);
          this.touchTab(existingId);
          return existingId;
        }
      } catch {
        this.cleanupTab(existingId);
      }
    }

    const inFlight = this.sessionCreateLocks.get(session);
    if (inFlight) return inFlight;

    const promise = this.createTabForSession(session, initialUrl || "about:blank").finally(() => {
      if (this.sessionCreateLocks.get(session) === promise) {
        this.sessionCreateLocks.delete(session);
      }
    });
    this.sessionCreateLocks.set(session, promise);
    return promise;
  }

  async openNewTab(session: string, url: string): Promise<number> {
    await this.ensureHydrated();
    return this.createTabForSession(session, url);
  }

  private async createTabForSession(session: string, initialUrl: string): Promise<number> {
    const created = await chrome.tabs.create({
      url: initialUrl,
      active: false,
    });
    if (created.id === undefined) {
      throw new Error("Chrome failed to create tab");
    }
    const tabId = created.id;
    this.tabsById.set(tabId, {
      tabId,
      session,
      adopted: false,
      attached: false,
      handoffActive: false,
      grouped: false,
      lastUsedAt: Date.now(),
    });
    this.sessionTabId.set(session, tabId);

    void chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {});
    await Promise.all([this.attach(tabId), this.placeInGroup(tabId, created.windowId)]);
    this.schedulePersistSessionState();
    return tabId;
  }

  async adoptTab(tabId: number, session: string): Promise<ManagedTabInfo> {
    await this.ensureHydrated();
    const info = await chrome.tabs.get(tabId);
    if (info.url && !isUrlAllowed(info.url)) {
      throw new Error(`Refusing to attach to internal browser page: ${info.url}`);
    }
    if (info.url && isRestrictedWebStoreUrl(info.url)) {
      throw new Error(`Chrome forbids debugger attachment on extension store page: ${info.url}`);
    }
    const existing = this.tabsById.get(tabId);
    if (existing && this.sessionTabId.get(existing.session) === tabId) {
      this.sessionTabId.delete(existing.session);
    }
    const prevSessionTab = this.sessionTabId.get(session);
    if (prevSessionTab !== undefined && prevSessionTab !== tabId) {
      this.sessionTabId.delete(session);
    }

    this.tabsById.set(tabId, {
      tabId,
      session,
      adopted: true,
      attached: false,
      handoffActive: false,
      grouped: false,
      lastUsedAt: Date.now(),
    });
    this.sessionTabId.set(session, tabId);
    await this.attach(tabId);
    this.schedulePersistSessionState();
    return {
      tabId,
      session,
      title: info.title || "",
      url: info.url || "",
      adopted: true,
      handoffActive: false,
      lastUsedAt: Date.now(),
    };
  }

  async attach(tabId: number): Promise<void> {
    const rec = this.tabsById.get(tabId);
    if (rec?.attached) return;

    const existingLock = this.attachLocks.get(tabId);
    if (existingLock) return existingLock;

    const task = (async () => {
      try {
        await chrome.debugger.attach({ tabId }, "1.3");
        if (rec) rec.attached = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.toLowerCase().includes("already attached")) {
          if (rec) rec.attached = true;
        } else {
          throw new Error(`Failed to attach debugger to tab ${tabId}: ${msg}`);
        }
      }
      // Enable Page + focus emulation in parallel (halves attach latency!)
      await Promise.all([
        chrome.debugger.sendCommand({ tabId }, "Page.enable").catch(() => {}),
        chrome.debugger
          .sendCommand({ tabId }, "Emulation.setFocusEmulationEnabled", { enabled: true })
          .catch(() => {}),
      ]);
    })().finally(() => {
      if (this.attachLocks.get(tabId) === task) {
        this.attachLocks.delete(tabId);
      }
    });

    this.attachLocks.set(tabId, task);
    return task;
  }

  async detachAndMaybeClose(tabId: number, forceClose = false): Promise<void> {
    await this.ensureHydrated();
    const rec = this.tabsById.get(tabId);
    this.cleanupTab(tabId);
    try {
      await chrome.debugger.detach({ tabId });
    } catch {
      // already detached
    }
    if (forceClose || (rec && !rec.adopted)) {
      this.closingTabIds.add(tabId);
      try {
        await chrome.tabs.remove(tabId);
      } catch {
        // already closed
      } finally {
        setTimeout(() => this.closingTabIds.delete(tabId), 250);
      }
      this.scheduleRecountGroups();
    }
  }

  async closeSessionGroup(session: string): Promise<number> {
    await this.ensureHydrated();
    const toClose: number[] = [];
    for (const rec of this.tabsById.values()) {
      if (rec.session === session) toClose.push(rec.tabId);
    }
    await Promise.all(toClose.map((tabId) => this.detachAndMaybeClose(tabId, false)));
    return toClose.length;
  }

  async recycleIdleTabs(): Promise<void> {
    await this.ensureHydrated();
    if (!this.settings.idleMinutes || this.settings.idleMinutes <= 0) return;
    const cutoff = Date.now() - this.settings.idleMinutes * 60_000;
    const staleIds: number[] = [];
    for (const rec of this.tabsById.values()) {
      if (!rec.adopted && !rec.handoffActive && rec.lastUsedAt < cutoff) {
        staleIds.push(rec.tabId);
      }
    }
    for (const id of staleIds) {
      await this.detachAndMaybeClose(id, true);
    }
  }

  async listManagedTabs(filterSession?: string): Promise<ManagedTabInfo[]> {
    await this.ensureHydrated();
    const records = Array.from(this.tabsById.values()).filter(
      (rec) => !filterSession || rec.session === filterSession,
    );
    const items = await Promise.all(
      records.map(async (rec): Promise<ManagedTabInfo | null> => {
        try {
          const info = await chrome.tabs.get(rec.tabId);
          return {
            tabId: rec.tabId,
            session: rec.session,
            title: info.title || "",
            url: info.url || "",
            adopted: rec.adopted,
            handoffActive: rec.handoffActive,
            lastUsedAt: rec.lastUsedAt,
          };
        } catch {
          this.cleanupTab(rec.tabId);
          return null;
        }
      }),
    );
    return items.filter((x): x is ManagedTabInfo => x !== null);
  }

  handleDetached(tabId: number): void {
    const rec = this.tabsById.get(tabId);
    if (rec) rec.attached = false;
    this.isolatedContexts.delete(tabId);
    this.runtimeInstalledCtx.delete(tabId);
    this.compositorStates.delete(tabId);
  }

  handleTabRemoved(tabId: number): void {
    this.cleanupTab(tabId);
    this.scheduleRecountGroups();
  }

  private cleanupTab(tabId: number): void {
    this.isolatedContexts.delete(tabId);
    this.runtimeInstalledCtx.delete(tabId);
    this.compositorStates.delete(tabId);
    this.navTrackers.delete(tabId);
    this.nextDialogPolicy.delete(tabId);
    this.lastDialogByTab.delete(tabId);
    this.openedChildrenByOpener.delete(tabId);
    this.childTabWaiters.delete(tabId);
    const rec = this.tabsById.get(tabId);
    if (!rec) return;
    this.tabsById.delete(tabId);
    if (this.sessionTabId.get(rec.session) === tabId) {
      // Point session to another surviving tab in the same session if one exists
      let replacement: number | undefined;
      for (const candidate of this.tabsById.values()) {
        if (candidate.session === rec.session) {
          replacement = candidate.tabId;
        }
      }
      if (replacement !== undefined) {
        this.sessionTabId.set(rec.session, replacement);
      } else {
        this.sessionTabId.delete(rec.session);
      }
    }
    this.schedulePersistSessionState();
  }

  // ---------- Tab Group Styling & Auto-Collapse ----------
  async countPondGroups(): Promise<number> {
    if (typeof chrome === "undefined" || !chrome.tabGroups?.query) return 0;
    try {
      const groups = await chrome.tabGroups.query({});
      return groups.filter((g) => isPondGroupTitle(g.title)).length;
    } catch {
      return 0;
    }
  }

  async expandTabGroup(tabId: number): Promise<void> {
    if (typeof chrome === "undefined" || !chrome.tabGroups?.update) return;
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.groupId !== undefined && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
        await chrome.tabGroups.update(tab.groupId, { collapsed: false });
      }
    } catch {
      // Non-fatal
    }
  }

  async settleTabGroup(tabId: number): Promise<void> {
    if (typeof chrome === "undefined" || !chrome.tabGroups?.get) return;
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.groupId !== undefined && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
        await this.collapseGroupUnlessActive(tab.groupId);
      }
    } catch {
      // Non-fatal
    }
  }

  async collapseWindowGroupsUnlessActive(windowId: number): Promise<void> {
    if (!this.settings.autoCollapseGroup) return;
    const groups = await this.findPondGroupsInWindow(windowId);
    for (const grp of groups) {
      await this.collapseGroupUnlessActive(grp.id);
    }
  }

  async syncAllGroupsAppearance(): Promise<void> {
    if (typeof chrome === "undefined" || !chrome.tabGroups?.query) return;
    try {
      const groups = (await chrome.tabGroups.query({})).filter((g) => isPondGroupTitle(g.title));
      for (const grp of groups) {
        await this.syncGroupAppearance(grp.id, true);
        await this.collapseGroupUnlessActive(grp.id);
      }
    } catch {
      // Non-fatal
    }
  }

  private async findPondGroupsInWindow(windowId: number): Promise<chrome.tabGroups.TabGroup[]> {
    if (typeof chrome === "undefined" || !chrome.tabGroups?.query) return [];
    try {
      const groups = await chrome.tabGroups.query({ windowId });
      return groups.filter((g) => isPondGroupTitle(g.title));
    } catch {
      return [];
    }
  }

  private scheduleKeepGroupFirst(windowId: number): void {
    const existing = this.keepFirstTimers.get(windowId);
    if (existing) clearTimeout(existing);
    this.keepFirstTimers.set(
      windowId,
      setTimeout(() => {
        this.keepFirstTimers.delete(windowId);
        void this.ensureHydrated().then(async () => {
          const groupId = this.groupIdsByWindow.get(windowId);
          if (groupId !== undefined) {
            await this.keepGroupFirst(windowId, groupId);
          }
        });
      }, 150),
    );
  }

  private scheduleRecountGroups(): void {
    if (typeof chrome === "undefined" || !chrome.tabGroups?.query) return;
    if (this.recountTimer) clearTimeout(this.recountTimer);
    this.recountTimer = setTimeout(() => {
      this.recountTimer = undefined;
      void chrome.tabGroups
        .query({})
        .then(async (groups) => {
          for (const grp of groups) {
            if (isPondGroupTitle(grp.title)) {
              await this.syncGroupAppearance(grp.id, false);
            }
          }
        })
        .catch(() => {});
    }, 120);
  }

  private async keepGroupFirst(windowId: number, groupId: number): Promise<void> {
    if (typeof chrome === "undefined" || !chrome.tabGroups?.move) return;
    try {
      const tabs = await chrome.tabs.query({ windowId });
      const pinned = tabs.filter((t) => t.pinned).length;
      const groupTabs = tabs.filter((t) => t.groupId === groupId);
      if (groupTabs.length === 0) return;
      const alreadyFirst = tabs
        .slice(pinned, pinned + groupTabs.length)
        .every((t) => t.groupId === groupId);
      if (!alreadyFirst) {
        await chrome.tabGroups.move(groupId, { index: pinned });
      }
    } catch {
      // Non-fatal
    }
  }

  private async syncGroupAppearance(groupId: number, includeColor: boolean): Promise<void> {
    if (typeof chrome === "undefined" || !chrome.tabGroups?.get) return;
    try {
      const group = await chrome.tabGroups.get(groupId);
      const tabs = await chrome.tabs.query({ groupId });
      if (tabs.length === 0) return;
      const desiredTitle = formatPondGroupTitle(tabs.length);
      const update: chrome.tabGroups.UpdateProperties = {};
      if (group.title !== desiredTitle) {
        update.title = desiredTitle;
      }
      if (includeColor && group.color !== this.settings.groupColor) {
        update.color = this.settings.groupColor;
      }
      if (Object.keys(update).length > 0) {
        await chrome.tabGroups.update(groupId, update);
      }
    } catch {
      // Group may have been closed
    }
  }

  private async collapseGroupUnlessActive(groupId: number): Promise<void> {
    if (
      !this.settings.autoCollapseGroup ||
      typeof chrome === "undefined" ||
      !chrome.tabGroups?.get
    ) {
      return;
    }
    try {
      const group = await chrome.tabGroups.get(groupId);
      if (group.collapsed) return;
      const [active] = await chrome.tabs.query({ active: true, windowId: group.windowId });
      if (active?.groupId === groupId) return;
      const groupTabs = await chrome.tabs.query({ groupId });
      const needsOpen = groupTabs.some(
        (t) => t.id !== undefined && this.tabsById.get(t.id)?.handoffActive === true,
      );
      if (needsOpen) return;
      await chrome.tabGroups.update(groupId, { collapsed: true });
    } catch {
      // Group may have been closed
    }
  }

  private async placeInGroup(tabId: number, windowId?: number): Promise<void> {
    if (!chrome.tabs.group || !chrome.tabGroups || windowId === undefined) return;
    const prev = this.groupLocksByWindow.get(windowId) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => this.placeInGroupSerial(tabId, windowId));
    this.groupLocksByWindow.set(windowId, next);
    await next;
  }

  private async placeInGroupSerial(tabId: number, windowId: number): Promise<void> {
    try {
      if (chrome.windows?.get) {
        const win = await chrome.windows.get(windowId).catch(() => undefined);
        if (win?.type === "popup") return;
      }

      let groupId = this.groupIdsByWindow.get(windowId);
      if (groupId !== undefined) {
        try {
          const existingGroup = await chrome.tabGroups.get(groupId);
          if (!isPondGroupTitle(existingGroup.title) || existingGroup.windowId !== windowId) {
            this.groupIdsByWindow.delete(windowId);
            groupId = undefined;
          }
        } catch {
          this.groupIdsByWindow.delete(windowId);
          groupId = undefined;
        }
      }

      if (groupId === undefined) {
        const existing = await this.findPondGroupsInWindow(windowId);
        if (existing.length > 0) {
          groupId = existing[0].id;
          this.groupIdsByWindow.set(windowId, groupId);
        }
      }

      if (groupId !== undefined) {
        await chrome.tabs.group({ tabIds: tabId, groupId });
      } else {
        groupId = await chrome.tabs.group({
          tabIds: tabId,
          createProperties: { windowId },
        });
        this.groupIdsByWindow.set(windowId, groupId);
      }

      const rec = this.tabsById.get(tabId);
      if (rec) rec.grouped = true;

      await Promise.all([
        this.keepGroupFirst(windowId, groupId),
        this.syncGroupAppearance(groupId, true),
      ]);
      await this.collapseGroupUnlessActive(groupId);
      this.schedulePersistSessionState();
    } catch {
      // Non-fatal
    }
  }

  // ---------- CDP Dispatch with Timeout Guard ----------
  async sendCdp<T = Record<string, unknown>>(
    tabId: number,
    method: string,
    params?: Record<string, unknown>,
    cdpTimeoutMs = 30_000,
  ): Promise<T> {
    await this.attach(tabId);
    this.touchTab(tabId);

    const runWithTimeout = async (): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const res = await Promise.race([
          chrome.debugger.sendCommand({ tabId }, method, params),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`CDP '${method}' timed out after ${cdpTimeoutMs}ms`)),
              cdpTimeoutMs,
            );
          }),
        ]);
        return (res ?? {}) as T;
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    try {
      return await runWithTimeout();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes("debugger is not attached")) {
        const rec = this.tabsById.get(tabId);
        if (rec) rec.attached = false;
        this.isolatedContexts.delete(tabId);
        this.runtimeInstalledCtx.delete(tabId);
        await this.attach(tabId);
        return await runWithTimeout();
      }
      throw err;
    }
  }

  private async getOrCreateIsolatedContext(tabId: number): Promise<number> {
    const cached = this.isolatedContexts.get(tabId);
    if (cached) return cached.contextId;

    const inFlight = this.isolatedContextLocks.get(tabId);
    if (inFlight) return inFlight;

    const task = (async () => {
      const tree = await this.sendCdp<{ frameTree?: { frame?: { id?: string } } }>(
        tabId,
        "Page.getFrameTree",
      );
      const frameId = tree.frameTree?.frame?.id;
      if (!frameId) {
        throw new Error("Unable to determine main frame ID for isolated world");
      }
      const nav = this.getOrCreateNavTracker(tabId);
      nav.mainFrameId = frameId;

      const world = await this.sendCdp<{ executionContextId: number }>(
        tabId,
        "Page.createIsolatedWorld",
        {
          frameId,
          worldName: "pond_isolated",
          grantUniveralAccess: false,
        },
      );
      this.isolatedContexts.set(tabId, {
        frameId,
        contextId: world.executionContextId,
      });
      return world.executionContextId;
    })().finally(() => {
      if (this.isolatedContextLocks.get(tabId) === task) {
        this.isolatedContextLocks.delete(tabId);
      }
    });

    this.isolatedContextLocks.set(tabId, task);
    return task;
  }

  private async ensurePageRuntime(tabId: number): Promise<number> {
    const contextId = await this.getOrCreateIsolatedContext(tabId);
    if (this.runtimeInstalledCtx.get(tabId) === contextId) {
      return contextId;
    }
    await this.sendCdp<CdpEvalResponse>(tabId, "Runtime.evaluate", {
      expression: RUNTIME_INSTALL_EXPR,
      contextId,
      returnByValue: true,
    });
    this.runtimeInstalledCtx.set(tabId, contextId);
    return contextId;
  }

  // Fast compiled-once runtime call (~40 bytes IPC instead of re-sending 12 KB JS every call).
  async evalRuntime<K extends keyof PondPageRuntime>(
    tabId: number,
    method: K,
    args: unknown[],
    userGesture = false,
    timeoutMs = 30_000,
  ): Promise<
    PondPageRuntime[K] extends (...a: never[]) => Promise<infer R>
      ? R
      : PondPageRuntime[K] extends (...a: never[]) => infer R
        ? R
        : unknown
  > {
    const callExpr = `window.__pondRt.${String(method)}(...${JSON.stringify(args)})`;
    const runAttempt = async () => {
      const contextId = await this.ensurePageRuntime(tabId);
      return this.sendCdp<CdpEvalResponse>(
        tabId,
        "Runtime.evaluate",
        {
          expression: callExpr,
          contextId,
          awaitPromise: true,
          returnByValue: true,
          ...(userGesture ? { userGesture: true } : {}),
        },
        timeoutMs,
      );
    };

    let res: CdpEvalResponse;
    try {
      res = await runAttempt();
    } catch (err) {
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      if (
        msg.includes("cannot find context") ||
        msg.includes("execution context was destroyed") ||
        msg.includes("inspected target navigated") ||
        msg.includes("unique context")
      ) {
        this.invalidateIsolatedContext(tabId);
        res = await runAttempt();
      } else {
        throw err;
      }
    }

    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        (typeof res.exceptionDetails.exception?.value === "string"
          ? res.exceptionDetails.exception.value
          : undefined) ||
        res.exceptionDetails.text ||
        "Runtime error";
      if (desc.includes("__pondRt") && desc.toLowerCase().includes("undefined")) {
        this.runtimeInstalledCtx.delete(tabId);
        res = await runAttempt();
        if (!res.exceptionDetails) {
          return res.result?.value as never;
        }
      }
      throw new Error(desc);
    }

    return res.result?.value as never;
  }

  async evalRuntimeRemoteObject(
    tabId: number,
    method: keyof PondPageRuntime,
    args: unknown[],
  ): Promise<{ objectId?: string }> {
    const contextId = await this.ensurePageRuntime(tabId);
    const res = await this.sendCdp<CdpEvalResponse>(tabId, "Runtime.evaluate", {
      expression: `window.__pondRt.${String(method)}(...${JSON.stringify(args)})`,
      contextId,
      returnByValue: false,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || "Failed to locate DOM element");
    }
    return (res.result ?? {}) as { objectId?: string };
  }

  // ---------- Screenshot (Skip 5.5s Dead Timeout When Compositor Known Suspended!) ----------
  async captureTabScreenshot(
    tabId: number,
    fullPage: boolean,
    allowFocus = false,
    format: "png" | "jpeg" | "webp" = "png",
    quality?: number,
  ): Promise<{ base64: string; mimeType: string }> {
    const mimeType =
      format === "jpeg" ? "image/jpeg" : format === "webp" ? "image/webp" : "image/png";
    const cdpParams: Record<string, unknown> = {
      format,
      fromSurface: true,
      captureBeyondViewport: fullPage,
    };
    if (format !== "png") {
      cdpParams.quality = Math.max(1, Math.min(100, quality ?? 82));
    }

    const take = () => this.sendCdp<{ data: string }>(tabId, "Page.captureScreenshot", cdpParams, 8_000);

    const fastFocusSwitch = async (): Promise<{ base64: string; mimeType: string }> => {
      const targetInfo = await chrome.tabs.get(tabId);
      if (targetInfo.windowId !== undefined && chrome.windows?.get) {
        const win = await chrome.windows.get(targetInfo.windowId).catch(() => undefined);
        if (win?.state === "minimized") {
          throw new Error(
            "Chrome window is minimized; restore the browser window before capturing a screenshot.",
          );
        }
      }
      const prevTabs =
        targetInfo.windowId !== undefined
          ? await chrome.tabs.query({ active: true, windowId: targetInfo.windowId })
          : [];
      const prevActiveId = prevTabs[0]?.id;
      let groupIdToCollapse: number | undefined;
      if (targetInfo.groupId !== undefined && targetInfo.groupId >= 0 && chrome.tabGroups) {
        try {
          const grp = await chrome.tabGroups.get(targetInfo.groupId);
          if (grp.collapsed) groupIdToCollapse = grp.id;
        } catch {
          // ignore
        }
      }

      try {
        if (groupIdToCollapse !== undefined) {
          await chrome.tabGroups.update(groupIdToCollapse, { collapsed: false }).catch(() => {});
        }
        await chrome.tabs.update(tabId, { active: true });
        await new Promise((r) => setTimeout(r, 120));
        const shot = await Promise.race<{ data: string } | null>([
          take().catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500)),
        ]);
        if (shot?.data) {
          this.markCompositorActive(tabId);
          return { base64: shot.data, mimeType };
        }
        throw new Error("Timed out capturing screenshot (browser window may be minimized or occluded)");
      } finally {
        if (prevActiveId !== undefined && prevActiveId !== tabId) {
          await chrome.tabs.update(prevActiveId, { active: true }).catch(() => {});
        }
        if (groupIdToCollapse !== undefined) {
          await chrome.tabGroups.update(groupIdToCollapse, { collapsed: true }).catch(() => {});
        }
      }
    };

    // Fast path: if compositor is already known suspended AND allowFocus=true, skip 5.5s futile wait!
    if (allowFocus && this.compositorStates.get(tabId) === "suspended") {
      return fastFocusSwitch();
    }

    const direct = await Promise.race<string | null>([
      take()
        .then((r) => r.data)
        .catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), allowFocus ? 1200 : 2500)),
    ]);
    if (direct) {
      this.markCompositorActive(tabId);
      return { base64: direct, mimeType };
    }

    if (allowFocus) {
      this.markCompositorSuspended(tabId);
      return fastFocusSwitch();
    }

    // Silent repaint nudge for background tab without stealing focus
    await this.sendCdp(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(
      () => {},
    );
    await this.evalExpr(
      tabId,
      "(() => { void document.documentElement?.offsetHeight; return true; })()",
      "ISOLATED",
    ).catch(() => {});

    const silentRetry = await Promise.race<string | null>([
      take()
        .then((r) => r.data)
        .catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
    ]);
    if (silentRetry) {
      this.markCompositorActive(tabId);
      return { base64: silentRetry, mimeType };
    }

    this.markCompositorSuspended(tabId);
    throw new Error(
      "Background tab compositor is suspended; pass allow_focus=true (or uncollapse the tab) to capture a screenshot without stealing OS focus by default.",
    );
  }

  // ---------- General JS Eval (With Safe Serialization Fallback) ----------
  async evalExpr<T = unknown>(
    tabId: number,
    expression: string,
    world: "ISOLATED" | "MAIN" = "ISOLATED",
    returnByValue = true,
    userGesture = false,
    timeoutMs = 30_000,
  ): Promise<T> {
    const runOnce = async (exprToRun: string): Promise<CdpEvalResponse> => {
      const params: Record<string, unknown> = {
        expression: exprToRun,
        awaitPromise: true,
        returnByValue,
        ...(userGesture ? { userGesture: true } : {}),
      };
      if (world === "ISOLATED") {
        params.contextId = await this.getOrCreateIsolatedContext(tabId);
      }
      return this.sendCdp<CdpEvalResponse>(tabId, "Runtime.evaluate", params, timeoutMs);
    };

    let res: CdpEvalResponse;
    try {
      res = await runOnce(expression);
    } catch (err) {
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      if (
        world === "ISOLATED" &&
        (msg.includes("cannot find context") ||
          msg.includes("execution context was destroyed") ||
          msg.includes("inspected target navigated") ||
          msg.includes("unique context"))
      ) {
        this.invalidateIsolatedContext(tabId);
        res = await runOnce(expression);
      } else if (
        returnByValue &&
        (msg.includes("object reference chain is too long") ||
          msg.includes("object couldn't be returned by value") ||
          msg.includes("could not be cloned"))
      ) {
        // Safely serialize circular/DOM/BigInt/Map/Set return values instead of failing
        const safeExpr = `(async () => {
          const __v = await (${expression});
          const __seen = new WeakSet();
          try {
            return JSON.parse(JSON.stringify(__v, (_k, val) => {
              if (typeof val === "bigint") return val.toString();
              if (val instanceof Map) return Object.fromEntries(val);
              if (val instanceof Set) return Array.from(val);
              if (val && typeof val === "object") {
                if (val.nodeType === 1) return "<" + String(val.tagName).toLowerCase() + (val.id ? "#" + val.id : "") + ">";
                if (__seen.has(val)) return "[Circular]";
                __seen.add(val);
              }
              return val;
            }));
          } catch {
            return String(__v);
          }
        })()`;
        res = await runOnce(safeExpr);
      } else {
        throw err;
      }
    }

    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        (typeof res.exceptionDetails.exception?.value === "string"
          ? res.exceptionDetails.exception.value
          : undefined) ||
        res.exceptionDetails.text ||
        "Evaluation error";
      throw new Error(desc);
    }

    if (!returnByValue) {
      return (res.result ?? {}) as T;
    }
    return res.result?.value as T;
  }

  async evalFn<T, A extends unknown[]>(
    tabId: number,
    func: (...args: A) => T | Promise<T>,
    args: A,
    world: "ISOLATED" | "MAIN" = "ISOLATED",
    userGesture = false,
    timeoutMs = 30_000,
  ): Promise<T> {
    const expression = `(${func.toString()})(...${JSON.stringify(args)})`;
    return this.evalExpr<T>(tabId, expression, world, true, userGesture, timeoutMs);
  }
}
