import type { ManagedTabInfo, PondSettings } from "../shared/protocol";

const BLOCKED_SCHEMES = [
  "chrome://",
  "chrome-extension://",
  "edge://",
  "devtools://",
  "file://",
  "view-source:",
  "about:config",
];

export function isUrlAllowed(url: string): boolean {
  const lower = url.trim().toLowerCase();
  return !BLOCKED_SCHEMES.some((prefix) => lower.startsWith(prefix));
}

interface InternalTabRecord {
  tabId: number;
  session: string;
  adopted: boolean;
  attached: boolean;
  handoffActive: boolean;
  lastUsedAt: number;
}

export class DebuggerHub {
  private tabsById = new Map<number, InternalTabRecord>();
  private sessionTabId = new Map<string, number>();
  private groupIdsByWindow = new Map<number, number>();
  private settings: PondSettings;

  constructor(settings: PondSettings) {
    this.settings = settings;
  }

  updateSettings(next: PondSettings): void {
    this.settings = next;
  }

  getTabIdForSession(session: string): number | undefined {
    return this.sessionTabId.get(session);
  }

  setHandoffActive(tabId: number, active: boolean): void {
    const rec = this.tabsById.get(tabId);
    if (rec) {
      rec.handoffActive = active;
      rec.lastUsedAt = Date.now();
    }
  }

  touchTab(tabId: number): void {
    const rec = this.tabsById.get(tabId);
    if (rec) rec.lastUsedAt = Date.now();
  }

  async ensureSessionTab(session: string, initialUrl?: string): Promise<number> {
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
      lastUsedAt: Date.now(),
    });
    this.sessionTabId.set(session, tabId);

    await this.placeInGroup(tabId, created.windowId);
    await this.attach(tabId);
    return tabId;
  }

  async adoptTab(tabId: number, session: string): Promise<ManagedTabInfo> {
    const info = await chrome.tabs.get(tabId);
    if (info.url && !isUrlAllowed(info.url)) {
      throw new Error(`Refusing to attach to internal browser page: ${info.url}`);
    }
    const existing = this.tabsById.get(tabId);
    if (existing) {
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
      lastUsedAt: Date.now(),
    });
    this.sessionTabId.set(session, tabId);
    await this.attach(tabId);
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
        return;
      }
      throw new Error(`Failed to attach debugger to tab ${tabId}: ${msg}`);
    }
  }

  async detachAndMaybeClose(tabId: number, forceClose = false): Promise<void> {
    const rec = this.tabsById.get(tabId);
    this.cleanupTab(tabId);
    try {
      await chrome.debugger.detach({ tabId });
    } catch {
      // already detached
    }
    if (forceClose || (rec && !rec.adopted)) {
      try {
        await chrome.tabs.remove(tabId);
      } catch {
        // already closed
      }
    }
  }

  async closeSessionGroup(session: string): Promise<number> {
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
  }

  handleTabRemoved(tabId: number): void {
    this.cleanupTab(tabId);
  }

  private cleanupTab(tabId: number): void {
    const rec = this.tabsById.get(tabId);
    if (!rec) return;
    this.tabsById.delete(tabId);
    if (this.sessionTabId.get(rec.session) === tabId) {
      this.sessionTabId.delete(rec.session);
    }
  }

  private async placeInGroup(tabId: number, windowId?: number): Promise<void> {
    if (!chrome.tabs.group || !chrome.tabGroups || windowId === undefined) return;
    try {
      let groupId = this.groupIdsByWindow.get(windowId);
      if (groupId !== undefined) {
        try {
          await chrome.tabGroups.get(groupId);
          await chrome.tabs.group({ tabIds: tabId, groupId });
          return;
        } catch {
          this.groupIdsByWindow.delete(windowId);
        }
      }
      groupId = await chrome.tabs.group({ tabIds: tabId });
      this.groupIdsByWindow.set(windowId, groupId);
      await chrome.tabGroups.update(groupId, {
        title: "Pond",
        color: this.settings.groupColor,
        collapsed: this.settings.autoCollapseGroup,
      });
    } catch {
      // Grouping can fail if window is closing or incognito mismatch; non-fatal
    }
  }

  async sendCdp<T = Record<string, unknown>>(
    tabId: number,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T> {
    await this.attach(tabId);
    this.touchTab(tabId);
    return (await chrome.debugger.sendCommand({ tabId }, method, params)) as T;
  }
}
