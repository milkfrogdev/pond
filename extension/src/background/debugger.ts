import type { ManagedTabInfo, PondSettings } from "../shared/protocol";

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

const SESSION_STATE_KEY = "pond_hub_state_v1";

export function isUrlAllowed(url: string): boolean {
  const lower = url.trim().toLowerCase();
  return !BLOCKED_SCHEMES.some((prefix) => lower.startsWith(prefix));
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
  private closingTabIds = new Set<number>();
  private isolatedContexts = new Map<number, IsolatedWorldEntry>();
  private warmedTabs = new Set<number>();
  private nextDialogPolicy = new Map<number, DialogPolicy>();
  private lastDialogByTab = new Map<number, DialogRecord>();
  private openedChildrenByOpener = new Map<number, number[]>();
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

      for (const rec of saved.tabs || []) {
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
      }
      await this.persistSessionState();
    } catch {
      // Non-fatal: start fresh in memory
    }
  }

  private async persistSessionState(): Promise<void> {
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
      void this.persistSessionState();
    }
  }

  touchTab(tabId: number): void {
    const rec = this.tabsById.get(tabId);
    if (rec) {
      rec.lastUsedAt = Date.now();
    }
  }

  invalidateIsolatedContext(tabId: number): void {
    this.isolatedContexts.delete(tabId);
  }

  invalidateTabFrameState(tabId: number): void {
    this.isolatedContexts.delete(tabId);
    this.warmedTabs.delete(tabId);
  }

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
      void this.persistSessionState();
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
      void this.persistSessionState();
    }
  }

  handleBrowserStartup(): void {
    this.groupIdsByWindow.clear();
    void this.persistSessionState();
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
    void chrome.tabs.update(childTabId, { autoDiscardable: false }).catch(() => {});
    void this.placeInGroup(childTabId, windowId);
    void this.persistSessionState();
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
    const out: OpenedChildTab[] = [];
    for (const id of ids) {
      try {
        const info = await chrome.tabs.get(id);
        const rec = this.tabsById.get(id);
        out.push({
          tabId: id,
          url: info.url || info.pendingUrl || "",
          title: info.title || "",
          session: rec?.session || "default",
        });
      } catch {
        // Tab closed immediately
      }
    }
    return out;
  }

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

    const created = await chrome.tabs.create({
      url: initialUrl || "about:blank",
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
    await this.attach(tabId);
    await this.placeInGroup(tabId, created.windowId);
    void this.persistSessionState();
    return tabId;
  }

  async adoptTab(tabId: number, session: string): Promise<ManagedTabInfo> {
    await this.ensureHydrated();
    const info = await chrome.tabs.get(tabId);
    if (info.url && !isUrlAllowed(info.url)) {
      throw new Error(`Refusing to attach to internal browser page: ${info.url}`);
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
    void this.persistSessionState();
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
    try {
      await chrome.debugger.sendCommand({ tabId }, "Page.enable");
    } catch {
      // Non-fatal if Page domain already enabled or transitioning
    }
    try {
      await chrome.debugger.sendCommand({ tabId }, "Emulation.setFocusEmulationEnabled", {
        enabled: true,
      });
    } catch {
      // Optional on unsupported targets
    }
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
    for (const tabId of toClose) {
      await this.detachAndMaybeClose(tabId, false);
    }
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
    const out: ManagedTabInfo[] = [];
    for (const rec of this.tabsById.values()) {
      if (filterSession && rec.session !== filterSession) continue;
      try {
        const info = await chrome.tabs.get(rec.tabId);
        out.push({
          tabId: rec.tabId,
          session: rec.session,
          title: info.title || "",
          url: info.url || "",
          adopted: rec.adopted,
          handoffActive: rec.handoffActive,
          lastUsedAt: rec.lastUsedAt,
        });
      } catch {
        this.cleanupTab(rec.tabId);
      }
    }
    return out;
  }

  handleDetached(tabId: number): void {
    const rec = this.tabsById.get(tabId);
    if (rec) rec.attached = false;
    this.isolatedContexts.delete(tabId);
    this.warmedTabs.delete(tabId);
  }

  handleTabRemoved(tabId: number): void {
    this.cleanupTab(tabId);
    this.scheduleRecountGroups();
  }

  private cleanupTab(tabId: number): void {
    this.isolatedContexts.delete(tabId);
    this.warmedTabs.delete(tabId);
    this.nextDialogPolicy.delete(tabId);
    this.lastDialogByTab.delete(tabId);
    this.openedChildrenByOpener.delete(tabId);
    const rec = this.tabsById.get(tabId);
    if (!rec) return;
    this.tabsById.delete(tabId);
    if (this.sessionTabId.get(rec.session) === tabId) {
      this.sessionTabId.delete(rec.session);
    }
    void this.persistSessionState();
  }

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
      // Non-fatal if window or group disappeared concurrently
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
    if (!this.settings.autoCollapseGroup || typeof chrome === "undefined" || !chrome.tabGroups?.get) {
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

      // Reuse any existing Pond tab group already present in this window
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

      await this.keepGroupFirst(windowId, groupId);
      await this.syncGroupAppearance(groupId, true);
      await this.collapseGroupUnlessActive(groupId);
      void this.persistSessionState();
    } catch {
      // Non-fatal if window is closing or incognito mismatch
    }
  }

  async ensureCompositorWarmed(tabId: number): Promise<boolean> {
    if (this.warmedTabs.has(tabId)) return true;
    try {
      await this.sendCdp(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true });
    } catch {
      // optional on older targets
    }
    const warmed = await Promise.race<boolean>([
      this.sendCdp(tabId, "Page.captureScreenshot", {
        format: "png",
        clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 },
        optimizeForSpeed: true,
      })
        .then(() => true)
        .catch(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 600)),
    ]);
    if (warmed) {
      this.warmedTabs.add(tabId);
    }
    return warmed;
  }

  async sendCdp<T = Record<string, unknown>>(
    tabId: number,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T> {
    await this.attach(tabId);
    this.touchTab(tabId);
    try {
      const res = await chrome.debugger.sendCommand({ tabId }, method, params);
      return (res ?? {}) as T;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes("debugger is not attached")) {
        const rec = this.tabsById.get(tabId);
        if (rec) rec.attached = false;
        this.isolatedContexts.delete(tabId);
        await this.attach(tabId);
        const retry = await chrome.debugger.sendCommand({ tabId }, method, params);
        return (retry ?? {}) as T;
      }
      throw err;
    }
  }

  private async getOrCreateIsolatedContext(tabId: number): Promise<number> {
    const cached = this.isolatedContexts.get(tabId);
    if (cached) return cached.contextId;

    const tree = await this.sendCdp<{ frameTree?: { frame?: { id?: string } } }>(
      tabId,
      "Page.getFrameTree",
    );
    const frameId = tree.frameTree?.frame?.id;
    if (!frameId) {
      throw new Error("Unable to determine main frame ID for isolated world");
    }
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
  }

  async captureTabScreenshot(
    tabId: number,
    fullPage: boolean,
    allowFocus = false,
  ): Promise<string> {
    const take = () =>
      this.sendCdp<{ data: string }>(tabId, "Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        captureBeyondViewport: fullPage,
      });

    const direct = await Promise.race<string | null>([
      take()
        .then((r) => r.data)
        .catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500)),
    ]);
    if (direct) {
      this.warmedTabs.add(tabId);
      return direct;
    }

    // Never steal OS window focus by default (no Page.bringToFront).
    // First attempt a silent in-tab repaint nudge in case the background renderer only paused.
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
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
    ]);
    if (silentRetry) {
      this.warmedTabs.add(tabId);
      return silentRetry;
    }

    if (!allowFocus) {
      throw new Error(
        "Background tab compositor is suspended; pass allow_focus=true (or uncollapse the tab) to capture a screenshot without stealing OS focus by default.",
      );
    }

    // Explicit opt-in only: briefly switch the active tab inside its own window
    // without calling Page.bringToFront (never raises Chrome over other desktop apps).
    const targetInfo = await chrome.tabs.get(tabId);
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
        await chrome.tabGroups
          .update(groupIdToCollapse, { collapsed: false })
          .catch(() => {});
      }
      await chrome.tabs.update(tabId, { active: true });
      await new Promise((r) => setTimeout(r, 150));
      const shot = await Promise.race<{ data: string } | null>([
        take().catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
      ]);
      if (shot?.data) {
        this.warmedTabs.add(tabId);
        return shot.data;
      }
      throw new Error("Timed out capturing screenshot (browser window may be minimized)");
    } finally {
      if (prevActiveId !== undefined && prevActiveId !== tabId) {
        await chrome.tabs.update(prevActiveId, { active: true }).catch(() => {});
      }
      if (groupIdToCollapse !== undefined) {
        await chrome.tabGroups
          .update(groupIdToCollapse, { collapsed: true })
          .catch(() => {});
      }
    }
  }

  async evalExpr<T = unknown>(
    tabId: number,
    expression: string,
    world: "ISOLATED" | "MAIN" = "ISOLATED",
    returnByValue = true,
    userGesture = false,
  ): Promise<T> {
    const runOnce = async (): Promise<CdpEvalResponse> => {
      const params: Record<string, unknown> = {
        expression,
        awaitPromise: true,
        returnByValue,
        ...(userGesture ? { userGesture: true } : {}),
      };
      if (world === "ISOLATED") {
        params.contextId = await this.getOrCreateIsolatedContext(tabId);
      }
      return this.sendCdp<CdpEvalResponse>(tabId, "Runtime.evaluate", params);
    };

    let res: CdpEvalResponse;
    try {
      res = await runOnce();
    } catch (err) {
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      if (
        world === "ISOLATED" &&
        (msg.includes("cannot find context") ||
          msg.includes("execution context was destroyed") ||
          msg.includes("unique context"))
      ) {
        this.isolatedContexts.delete(tabId);
        res = await runOnce();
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
  ): Promise<T> {
    const expression = `(${func.toString()})(...${JSON.stringify(args)})`;
    return this.evalExpr<T>(tabId, expression, world, true, userGesture);
  }
}
