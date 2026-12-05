import type { LocalePreference, TabGroupColor } from "./protocol";

export type EffectiveLocale = "zh" | "en";

export function resolveEffectiveLocale(pref: LocalePreference): EffectiveLocale {
  if (typeof window !== "undefined") {
    const q = new URLSearchParams(window.location.search).get("lang");
    if (q === "zh" || q === "en") return q;
  }
  if (pref === "zh" || pref === "en") return pref;
  const raw =
    (typeof chrome !== "undefined" && chrome.i18n?.getUILanguage?.()) ||
    (typeof navigator !== "undefined" ? navigator.language : "en") ||
    "en";
  return raw.toLowerCase().startsWith("zh") ? "zh" : "en";
}

const MESSAGES = {
  zh: {
    pageTitleOptions: "Pond 控制台",
    navLabel: "主导航",
    navConnection: "连接与配对",
    navTabs: "托管标签页",
    navPreferences: "偏好设置",
    navLogs: "活动记录",
    statusConnected: "已连接",
    statusConnecting: "连接中",
    statusError: "未连通",
    statusPending: "待重连",
    statusUnpaired: "未配对",
    sideReady: "中继通道就绪",
    sideConnecting: "正在握手连接",
    sideError: "未连通本地中继",
    sidePending: "等待中继唤醒",
    sideUnpaired: "等待输入配对码",
    tipThemeToggle: "切换深浅外观",
    tipSwitchLight: "切换到浅色外观",
    tipSwitchDark: "切换到深色外观",
    tipOpenOptions: "打开控制台",
    tipThemeLight: "浅色外观",
    tipThemeDark: "深色外观",
    tipThemeAuto: "跟随系统",
    tipCopyPair: "复制终端配对命令",
    tipCopyCmd: "复制命令",
    tipReconnect: "重新测试连接",
    tipUnpair: "断开与本地中继的绑定",
    tipFocusTab: "点击切换到该标签页",
    cardPairTitle: "配对本地中继",
    cardBridgeTitle: "浏览器桥梁",
    cardTabsTitle: "托管中的标签页",
    cardRelayPairTitle: "本地中继与配对码",
    cardCliTitle: "终端配对与安装命令",
    cardCliNote: "本地 CLI",
    cardSummaryTitle: "实时概况",
    cardFlowTitle: "配对流程",
    cardManagedTabsTitle: "当前由 Pond 管理的标签页",
    cardPolicyTitle: "中继与标签组策略",
    cardAppearanceTitle: "界面外观",
    cardLanguageTitle: "界面语言",
    cardPreviewTitle: "Chrome 标签组预览",
    cardLogsTitle: "近期操作流水",
    btnCopy: "复制",
    btnCopied: "已复制",
    btnPair: "配对连接",
    btnReconnect: "重连",
    btnTestReconnect: "测试重连",
    btnAdopt: "接入当前标签页",
    btnUnpair: "解除配对",
    btnUnpairConfirm: "确认解除？",
    btnRefresh: "刷新",
    btnSave: "保存",
    btnClear: "清空",
    btnFocus: "切换查看",
    btnRelease: "释放",
    btnClose: "关闭",
    placeholderPairShort: "输入 8 位配对码",
    placeholderPairLong: "输入终端生成的 8 位配对码",
    kvInstance: "当前实例",
    kvRelayPort: "本地中继端口",
    kvRelayAddr: "本地中继地址",
    emptyTabs: "当前没有正在执行的标签页",
    emptyLogs: "暂无操作记录",
    emptyLogsFiltered: "当前筛选下没有记录",
    untitledTab: "未命名标签页",
    localSession: "本地会话",
    tagAdoptedShort: "已接管",
    tagAdoptedLong: "已接管个人页",
    cmdPairLabel: "生成配对码",
    cmdInstallLabel: "接入 AI 客户端与 MCP",
    cmdDoctorLabel: "自检本机环境与通道",
    sumChannelLabel: "通道安全",
    sumChannelVal: "本地回环 HMAC 鉴权",
    sumTabsLabel: "托管标签页",
    sumLogsLabel: "操作流水",
    sumVersionLabel: "扩展版本",
    step1Title: "终端获取一次性配对码",
    step1Desc: "本地生成 8 位字母数字验证码，有效期 10 分钟",
    step2Title: "协商共享密钥并持久连接",
    step2Desc: "绑定后断线自动重连，无需每次重启浏览器",
    step3Title: "隔离在独立标签组运行",
    step3Desc: "网页会话集中归入 Pond 分组，随时可接管或关闭",
    statTabsTotal: "托管标签总数",
    statTabsAuto: "自动会话页",
    statTabsAdopted: "接管个人页",
    statLogsTotal: "累计操作记录",
    statLogsOk: "成功执行",
    statLogsErr: "异常记录",
    setPortLabel: "本地中继端口",
    setPortDesc: "默认 19816，须与客户端本地服务端口一致",
    setColorLabel: "标签组颜色",
    setColorDesc: "代理新开后台标签页归组时使用的 Chrome 分组色",
    setCollapseLabel: "自动折叠标签组",
    setCollapseDesc: "后台代理页面默认收起，减少占用个人标签栏空间",
    setIdleLabel: "空闲标签自动回收",
    setIdleDesc: "超时未操作且未处于人工接管状态的会话页自动关闭",
    setThemeDesc: "控制弹窗与控制台画布的日夜主题表现",
    setLangDesc: "自动匹配浏览器界面语言，或手动锁定中英文",
    colorGreen: "墨绿",
    colorBlue: "海蓝",
    colorGrey: "石板灰",
    optOn: "开启",
    optOff: "关闭",
    optMin10: "10 分钟",
    optMin30: "30 分钟",
    optMin60: "60 分钟",
    optMin0: "不回收",
    optAuto: "跟随系统",
    optLight: "浅色",
    optDark: "深色",
    optLangAuto: "自动",
    optLangZh: "中文",
    optLangEn: "English",
    filterAll: "全部",
    filterOk: "成功",
    filterErr: "失败",
    logDone: "完成",
    logFail: "失败",
    previewCollapsedHint: "已收起会话页",
    toastEnterCode: "请输入完整 8 位配对码",
    toastPairFail: "配对失败",
    toastPairOk: "配对成功",
    toastReconnecting: "已发起重连",
    toastAdoptFail: "接管失败",
    toastAdoptOk: "已接管当前标签页",
    toastCopiedPair: "已复制配对命令",
    toastCopyFail: "复制失败，请手动选中复制",
    toastCopied: "已复制到剪贴板",
    toastUnpaired: "已解除配对",
    toastSaved: "设置已保存",
    toastPortRange: "端口范围需在 1024 到 65535 之间",
    toastCleared: "记录已清空",
    toastOpFail: "操作失败",
    actions: {
      tabs_list: "查询标签页列表",
      tabs_open: "新建会话标签页",
      tabs_close: "关闭托管标签页",
      tabs_adopt: "接管当前标签页",
      tabs_group_close: "清理会话标签组",
      navigate: "访问目标网页",
      back: "返回上一页",
      forward: "前进下一页",
      reload: "刷新当前页面",
      snapshot: "提取交互元素结构",
      read: "提取页面正文内容",
      click: "点击页面元素",
      fill: "填写输入内容",
      select: "选择下拉选项",
      upload: "上传本地文件",
      press: "触发键盘按键",
      hover: "悬停页面元素",
      scroll: "滚动页面视图",
      wait: "等待页面元素",
      eval: "读取页面状态",
      screenshot: "截取当前画面",
      dialog: "处理页面弹窗",
      capture_arm: "准备捕获文件下载",
      capture_read: "读取下载数据",
      handoff: "等待人工接管确认",
      batch: "批量执行页面操作",
      fetch_many: "并发采集多页面",
    } as Record<string, string>,
  },
  en: {
    pageTitleOptions: "Pond Console",
    navLabel: "Main Navigation",
    navConnection: "Connection",
    navTabs: "Managed Tabs",
    navPreferences: "Preferences",
    navLogs: "Activity",
    statusConnected: "Connected",
    statusConnecting: "Connecting",
    statusError: "Offline",
    statusPending: "Reconnect",
    statusUnpaired: "Unpaired",
    sideReady: "Relay ready",
    sideConnecting: "Handshaking",
    sideError: "Relay unreachable",
    sidePending: "Waiting for relay",
    sideUnpaired: "Awaiting pair code",
    tipThemeToggle: "Toggle appearance",
    tipSwitchLight: "Switch to light mode",
    tipSwitchDark: "Switch to dark mode",
    tipOpenOptions: "Open console",
    tipThemeLight: "Light mode",
    tipThemeDark: "Dark mode",
    tipThemeAuto: "Follow system",
    tipCopyPair: "Copy pairing command",
    tipCopyCmd: "Copy command",
    tipReconnect: "Test connection",
    tipUnpair: "Disconnect this browser from local relay",
    tipFocusTab: "Click to focus this tab",
    cardPairTitle: "Pair Local Relay",
    cardBridgeTitle: "Browser Bridge",
    cardTabsTitle: "Managed Tabs",
    cardRelayPairTitle: "Local Relay & Pairing",
    cardCliTitle: "CLI Quick Commands",
    cardCliNote: "Local CLI",
    cardSummaryTitle: "Live Overview",
    cardFlowTitle: "How Pairing Works",
    cardManagedTabsTitle: "Tabs Managed by Pond",
    cardPolicyTitle: "Relay & Tab Group Policy",
    cardAppearanceTitle: "Appearance",
    cardLanguageTitle: "Language",
    cardPreviewTitle: "Tab Group Preview",
    cardLogsTitle: "Recent Activity",
    btnCopy: "Copy",
    btnCopied: "Copied",
    btnPair: "Pair",
    btnReconnect: "Retry",
    btnTestReconnect: "Reconnect",
    btnAdopt: "Adopt Active Tab",
    btnUnpair: "Unpair",
    btnUnpairConfirm: "Confirm?",
    btnRefresh: "Refresh",
    btnSave: "Save",
    btnClear: "Clear",
    btnFocus: "Focus",
    btnRelease: "Release",
    btnClose: "Close",
    placeholderPairShort: "8-char pair code",
    placeholderPairLong: "Enter 8-character code from terminal",
    kvInstance: "Browser",
    kvRelayPort: "Relay Port",
    kvRelayAddr: "Relay Address",
    emptyTabs: "No active tabs managed by Pond",
    emptyLogs: "No activity recorded yet",
    emptyLogsFiltered: "No entries match this filter",
    untitledTab: "Untitled tab",
    localSession: "local session",
    tagAdoptedShort: "Adopted",
    tagAdoptedLong: "Adopted tab",
    cmdPairLabel: "Generate pairing code",
    cmdInstallLabel: "Configure AI clients & MCP",
    cmdDoctorLabel: "Run local environment check",
    sumChannelLabel: "Transport",
    sumChannelVal: "Loopback HMAC auth",
    sumTabsLabel: "Managed Tabs",
    sumLogsLabel: "Activity Log",
    sumVersionLabel: "Extension",
    step1Title: "Generate a one-time code in CLI",
    step1Desc: "Creates an 8-character local code valid for 10 minutes",
    step2Title: "Negotiate shared secret & persist",
    step2Desc: "Auto-reconnects across restarts without repeat prompts",
    step3Title: "Run inside an isolated tab group",
    step3Desc: "Agent tabs stay neatly grouped and can be released anytime",
    statTabsTotal: "Total Managed",
    statTabsAuto: "Agent Sessions",
    statTabsAdopted: "Adopted Tabs",
    statLogsTotal: "Total Actions",
    statLogsOk: "Succeeded",
    statLogsErr: "Failed",
    setPortLabel: "Local Relay Port",
    setPortDesc: "Default 19816; must match the local pond CLI port",
    setColorLabel: "Tab Group Color",
    setColorDesc: "Chrome tab group accent for background agent sessions",
    setCollapseLabel: "Auto-collapse Group",
    setCollapseDesc: "Keep background agent tabs collapsed out of your way",
    setIdleLabel: "Idle Tab Recycle",
    setIdleDesc: "Close idle agent tabs automatically (never closes adopted tabs)",
    setThemeDesc: "Control light or dark canvas for popup and console",
    setLangDesc: "Follow browser language automatically or lock ZH / EN",
    colorGreen: "Green",
    colorBlue: "Blue",
    colorGrey: "Grey",
    optOn: "On",
    optOff: "Off",
    optMin10: "10 min",
    optMin30: "30 min",
    optMin60: "60 min",
    optMin0: "Never",
    optAuto: "System",
    optLight: "Light",
    optDark: "Dark",
    optLangAuto: "Auto",
    optLangZh: "中文",
    optLangEn: "English",
    filterAll: "All",
    filterOk: "OK",
    filterErr: "Failed",
    logDone: "Done",
    logFail: "Error",
    previewCollapsedHint: "Collapsed tabs",
    toastEnterCode: "Enter a full 8-character pairing code",
    toastPairFail: "Pairing failed",
    toastPairOk: "Paired successfully",
    toastReconnecting: "Reconnect triggered",
    toastAdoptFail: "Failed to adopt tab",
    toastAdoptOk: "Active tab adopted",
    toastCopiedPair: "Copied pairing command",
    toastCopyFail: "Copy failed; select manually",
    toastCopied: "Copied to clipboard",
    toastUnpaired: "Browser unpaired",
    toastSaved: "Settings saved",
    toastPortRange: "Port must be between 1024 and 65535",
    toastCleared: "Activity cleared",
    toastOpFail: "Action failed",
    actions: {
      tabs_list: "List managed tabs",
      tabs_open: "Open session tab",
      tabs_close: "Close managed tab",
      tabs_adopt: "Adopt active tab",
      tabs_group_close: "Close session group",
      navigate: "Navigate to URL",
      back: "Go back",
      forward: "Go forward",
      reload: "Reload page",
      snapshot: "Capture DOM snapshot",
      read: "Extract page text",
      click: "Click element",
      fill: "Fill input",
      select: "Select option",
      upload: "Upload local file",
      press: "Press key combo",
      hover: "Hover element",
      scroll: "Scroll viewport",
      wait: "Wait for element",
      eval: "Evaluate expression",
      screenshot: "Capture screenshot",
      dialog: "Handle JS dialog",
      capture_arm: "Arm Blob capture",
      capture_read: "Read captured Blob",
      handoff: "Human handoff",
      batch: "Run batched actions",
      fetch_many: "Parallel fetch pages",
    } as Record<string, string>,
  },
} as const;

export type I18nDict = {
  readonly [K in keyof (typeof MESSAGES)["zh"]]: K extends "actions"
    ? Record<string, string>
    : string;
};

export function getDict(locale: EffectiveLocale): I18nDict {
  return MESSAGES[locale] as unknown as I18nDict;
}

export function formatTabCount(locale: EffectiveLocale, n: number): string {
  return locale === "zh" ? `${n} 个` : `${n} tabs`;
}

export function formatLogCount(locale: EffectiveLocale, n: number): string {
  return locale === "zh" ? `${n} 条` : `${n} entries`;
}

export function formatGroupPreviewNote(
  locale: EffectiveLocale,
  color: TabGroupColor,
  collapsed: boolean,
): string {
  const d = getDict(locale);
  const label = color === "blue" ? d.colorBlue : color === "grey" ? d.colorGrey : d.colorGreen;
  if (locale === "zh") {
    return collapsed
      ? `${label}标签组，新建后台会话后默认收起`
      : `${label}标签组，保持展开以查看代理操作页面`;
  }
  return collapsed
    ? `${label} group, auto-collapsed when agents open background tabs`
    : `${label} group, stays expanded so you can watch agent activity`;
}

export function applyStaticI18n(locale: EffectiveLocale): void {
  const dict = getDict(locale);
  document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";

  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    const key = el.dataset.i18n as keyof I18nDict;
    const val = dict[key];
    if (typeof val === "string") {
      el.textContent = val;
    }
  });

  document.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]").forEach((el) => {
    const key = el.dataset.i18nPlaceholder as keyof I18nDict;
    const val = dict[key];
    if (typeof val === "string") {
      el.placeholder = val;
    }
  });

  document.querySelectorAll<HTMLElement>("[data-i18n-tip]").forEach((el) => {
    const key = el.dataset.i18nTip as keyof I18nDict;
    const val = dict[key];
    if (typeof val === "string") {
      el.dataset.tip = val;
      if (el.hasAttribute("aria-label")) {
        el.setAttribute("aria-label", val);
      }
    }
  });
}
