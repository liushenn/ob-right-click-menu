const { Plugin, PluginSettingTab, Setting } = require('obsidian');

const DEFAULTS = {
  lang: 'zh',       // 'zh' | 'en'
  pinned: [],       // command ids pinned to the top of the menu
  hiddenItems: [],  // menu item labels to hide
  knownItems: [],   // labels seen so far
  separate: true,
  groupMode: 'plugin', // 'none' | 'plugin' | 'single'
  colorize: true,    // tint group titles / grouped items
};

// Dynamic labels (search commands such as 查询 “关键词”) would grow forever.
const MAX_KNOWN = 300;
const isDynamic = (label) => label.length > 30 || /[“”"'「」『』]/.test(label);

// Group colours need to read on both light and dark themes.
const PALETTE = ['#7c9cff', '#5ec8a1', '#e0a35c', '#d68fc4', '#9aa7ff', '#c9b56b', '#8fd0e8'];
const CORE_IDS = new Set([
  'app', 'editor', 'workspace', 'file-explorer', 'global-search', 'switcher', 'graph',
  'backlink', 'outgoing-link', 'tag', 'tag-pane', 'page-preview', 'note-composer', 'command-palette',
  'markdown', 'file-recovery', 'bookmarks', 'outline', 'word-count', 'daily-notes',
  'templates', 'random-note', 'zk-prefixer', 'audio-recorder', 'slash-command', 'canvas',
  'properties', 'sync', 'theme', 'mobile', 'bases',
]);

const STR = {
  zh: {
    title: '右键菜单',
    intro: '在正文里右键几次，菜单项会被收集到这里，然后逐个开关。',
    lang: '界面语言',
    separate: '自定义命令前加分隔线',
    hide: '隐藏右键菜单项',
    hideDesc: (n) => `已收集 ${n} 项 · 勾选 = 显示，取消 = 移除`,
    searchItems: '搜索菜单项…',
    group: '固定命令的排列方式',
    groupDesc: '分组后命令收进子菜单，右键菜单不再是一长列。',
    groupNone: '平铺（现在的样子）',
    groupSingle: '全部收进「常用」子菜单',
    groupPlugin: '按来源插件分组',
    colorize: '给分组上色',
    colorizeDesc: '每个分组配一种颜色，长菜单里更好认。',
    pinnedGroup: '常用',
    selfTest: '颜色自检',
    selfTestDesc: '弹出一个三色测试菜单：如果它也没颜色，说明是主题 CSS 覆盖，而不是菜单渲染问题。',
    selfTestBtn: '弹出测试菜单',
    others: '其他插件',
    pin: '添加命令到右键菜单',
    pinDesc: '勾选后出现在右键菜单最上方；这里列出 Obsidian 全部命令。',
    empty: '还没收集到菜单项，去正文里右键几次再回来',
    noItems: '没有匹配的菜单项',
    noCmds: '没有匹配的命令',
  },
  en: {
    title: 'Right-click menu',
    intro: 'Right-click in a note a few times: items are collected here, then toggle each one.',
    lang: 'Language',
    separate: 'Separator before custom commands',
    hide: 'Hide menu items',
    hideDesc: (n) => `Collected ${n} · checked = shown, unchecked = removed`,
    searchItems: 'Search menu items…',
    group: 'Layout of pinned commands',
    groupDesc: 'Grouped commands move into submenus, so the menu stays one short list.',
    groupNone: 'Flat (current)',
    groupSingle: 'All inside one “Pinned” submenu',
    groupPlugin: 'Group by source plugin',
    colorize: 'Colour the groups',
    colorizeDesc: 'One colour per group makes a long menu easier to scan.',
    pinnedGroup: 'Pinned',
    selfTest: 'Colour self-test',
    selfTestDesc: 'Opens a three-colour test menu. If that one is grey too, a theme CSS rule is overriding it rather than the menu rendering.',
    selfTestBtn: 'Open test menu',
    others: 'Other plugins',
    pin: 'Pin commands to the context menu',
    pinDesc: 'Checked commands appear at the top of the menu. All commands are listed.',
    searchCmds: 'Search commands…',
    empty: 'No menu items collected yet — right-click in a note a few times',
    noItems: 'No matching menu items',
    noCmds: 'No matching commands',
  },
};

const nameOf = (c) => (typeof c.name === 'function' ? c.name() : c.name);
const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();

// MenuItem keeps its title in an internal element; the field name has moved
// around between Obsidian versions, so probe the known shapes defensively.
const titleElOf = (it) => {
  if (!it) return null;
  const candidates = [
    it.titleEl,
    it.dom && it.dom.titleEl,
    it.dom && it.dom.querySelector && it.dom.querySelector('.menu-item-title'),
  ];
  for (const el of candidates) {
    if (el && typeof el.textContent === 'string') return el;
  }
  return null;
};

const labelOf = (it) => {
  if (!it) return '';
  try {
    const el = titleElOf(it);
    if (el) return norm(el.textContent);
    if (typeof it.title === 'string') return norm(it.title);
  } catch (e) {
    /* private field changed: fall through */
  }
  return '';
};

// MenuItem exposes no colour API; tint the internal title element instead.
// MenuItem exposes no colour API, and themes can override inline text colour,
// so tint through a class + CSS variable (with inline colour as a fallback).
const COLOR_STYLE_ID = 'right-click-menu-colors';
const TINT_CSS = `
.menu-item.rcm-tint > .menu-item-title { color: var(--rcm-color) !important; }
.menu-item.rcm-tint > .menu-item-icon { color: var(--rcm-color) !important; }
.menu-item.rcm-group > .menu-item-title { font-weight: 600 !important; }
.menu .menu-item.rcm-tint { box-shadow: inset 3px 0 0 var(--rcm-color) !important; }
`;

const ensureTintCss = () => {
  if (typeof document === 'undefined' || document.getElementById(COLOR_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = COLOR_STYLE_ID;
  style.textContent = TINT_CSS;
  document.head.appendChild(style);
};

const tint = (it, color, strong) => {
  if (!color) return;
  ensureTintCss();
  try {
    const title = titleElOf(it);
    const row =
      it.dom && it.dom.classList ? it.dom : title && title.parentElement ? title.parentElement : title;
    if (row && row.style && row.classList) {
      row.style.setProperty('--rcm-color', color);
      row.classList.add('rcm-tint');
      if (strong) row.classList.add('rcm-group');
    }
    if (title && title.style) title.style.color = color;
  } catch (e) {
    /* private field changed: skip colouring */
  }
};

class MenuTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
    this.query = '';
    this.itemQuery = '';
  }

  t(k) {
    const dict = STR[this.plugin.settings.lang] || STR.zh;
    const v = dict[k] !== undefined ? dict[k] : STR.zh[k];
    return typeof v === 'function' ? v(this.plugin.settings.knownItems.length) : v;
  }

  display() {
    const el = this.containerEl;
    el.empty();
    el.createEl('h2', { text: this.t('title') });
    el.createEl('div', { cls: 'setting-item-description', text: this.t('intro') });

    new Setting(el)
      .setName(this.t('lang'))
      .addDropdown((d) =>
        d
          .addOption('zh', '中文')
          .addOption('en', 'English')
          .setValue(this.plugin.settings.lang)
          .onChange(async (v) => {
            this.plugin.settings.lang = v === 'en' ? 'en' : 'zh';
            this.plugin.queueSave();
            this.display();
          })
      );

    new Setting(el).setName(this.t('separate')).addToggle((tog) =>
      tog.setValue(this.plugin.settings.separate).onChange((v) => {
        this.plugin.settings.separate = v;
        this.plugin.queueSave();
      })
    );

    new Setting(el)
      .setName(this.t('group'))
      .setDesc(this.t('groupDesc'))
      .addDropdown((d) =>
        d
          .addOption('none', this.t('groupNone'))
          .addOption('single', this.t('groupSingle'))
          .addOption('plugin', this.t('groupPlugin'))
          .setValue(this.plugin.settings.groupMode)
          .onChange((v) => {
            this.plugin.settings.groupMode = ['single', 'plugin'].includes(v) ? v : 'none';
            this.plugin.queueSave();
          })
      );

    new Setting(el)
      .setName(this.t('colorize'))
      .setDesc(this.t('colorizeDesc'))
      .addToggle((tog) =>
        tog.setValue(this.plugin.settings.colorize).onChange((v) => {
          this.plugin.settings.colorize = v;
          this.plugin.queueSave();
        })
      );

    new Setting(el)
      .setName(this.t('selfTest'))
      .setDesc(this.t('selfTestDesc'))
      .addButton((b) =>
        b.setButtonText(this.t('selfTestBtn')).onClick(() => this.testColors())
      );

    const itemsBox = el.createDiv();
    this.styleBox(itemsBox);
    if (this.plugin.settings.knownItems.length === 0) {
      itemsBox.createDiv({ cls: 'setting-item-description', text: this.t('empty') });
    }
    new Setting(el)
      .setName(this.t('hide'))
      .setDesc(this.t('hideDesc'))
      .addText((tx) => {
        tx.setPlaceholder(this.t('searchItems'));
        tx.onChange((v) => {
          this.itemQuery = v.trim().toLowerCase();
          this.renderItems(itemsBox);
        });
      });
    el.appendChild(itemsBox);
    this.renderItems(itemsBox);

    const cmdBox = el.createDiv();
    this.styleBox(cmdBox);
    new Setting(el)
      .setName(this.t('pin'))
      .setDesc(this.t('pinDesc'))
      .addText((tx) => {
        tx.setPlaceholder(this.t('searchCmds'));
        tx.onChange((v) => {
          this.query = v.trim().toLowerCase();
          this.renderCommands(cmdBox);
        });
      });
    el.appendChild(cmdBox);
    this.renderCommands(cmdBox);
  }

  // Opens a throwaway menu with three colours: if this one is grey, the issue is
  // theming/CSS; if this one is coloured, the issue is in the real menu path.
  testColors() {
    const { Menu } = require('obsidian');
    const menu = new Menu();
    PALETTE.slice(0, 3).forEach((color, i) => {
      menu.addItem((item) => {
        item.setTitle(`色块测试 ${i + 1} / colour ${i + 1}`).setIcon('palette');
        tint(item, color, i === 0);
      });
    });
    menu.addItem((item) => {
      item.setTitle('子菜单测试 / submenu').setIcon('chevron-right');
      const sub = item.setSubmenu ? item.setSubmenu() : null;
      tint(item, PALETTE[1], true);
      if (sub && typeof sub.addItem === 'function') {
        sub.addItem((child) => {
          child.setTitle('子项 / child').setIcon('dot');
          tint(child, PALETTE[1], false);
        });
      }
    });
    menu.addItem((item) => item.setTitle('— 分隔 —').setIcon('minus'));
    const rect = { x: 320, y: 240, width: 0, height: 0 };
    if (menu.showAtPosition) menu.showAtPosition(rect);
    else menu.showAtMouseEvent({ clientX: 320, clientY: 240 });
    console.info('[right-click-menu] colour self-test opened');
  }

  styleBox(box) {
    box.style.cssText =
      'max-height:320px;overflow:auto;border:1px solid var(--background-modifier-border);' +
      'border-radius:6px;padding:6px 8px;margin-bottom:10px';
  }

  row(title, id, checked, onToggle) {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:3px 0';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = checked;
    const label = document.createElement('span');
    label.textContent = title;
    label.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    const meta = document.createElement('span');
    meta.textContent = id || '';
    meta.style.cssText =
      'opacity:.35;font-size:.72em;max-width:46%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    cb.addEventListener('change', () => onToggle(cb.checked));
    row.append(cb, label, meta);
    return row;
  }

  renderItems(box) {
    box.empty();
    const s = this.plugin.settings;
    const q = this.itemQuery;
    const all = Array.from(new Set(s.knownItems)).sort((a, b) => a.localeCompare(b));
    const list = all.filter((x) => x.toLowerCase().includes(q));
    if (!list.length) {
      if (!all.length) return;
      box.createDiv({ cls: 'setting-item-description', text: this.t('noItems') });
      return;
    }
    const hidden = new Set(s.hiddenItems);
    list.forEach((label) => {
      box.appendChild(
        this.row(label, '', !hidden.has(label), (on) => {
          const i = s.hiddenItems.indexOf(label);
          if (!on && i < 0) s.hiddenItems.push(label);
          if (on && i >= 0) s.hiddenItems.splice(i, 1);
          this.plugin.queueSave();
        })
      );
    });
  }

  renderCommands(box) {
    box.empty();
    const q = this.query;
    const pinned = this.plugin.settings.pinned;
    const all = Object.values(this.app.commands.commands)
      .map((c) => ({ id: c.id, name: nameOf(c) }))
      .filter((c) => c.name && c.name.toLowerCase().includes(q));
    all.sort((a, b) => a.name.localeCompare(b.name));
    if (!all.length) {
      box.createDiv({ cls: 'setting-item-description', text: this.t('noCmds') });
      return;
    }
    all.forEach((c) => {
      box.appendChild(
        this.row(c.name, c.id, pinned.includes(c.id), (on) => {
          const i = pinned.indexOf(c.id);
          if (on && i < 0) pinned.push(c.id);
          if (!on && i >= 0) pinned.splice(i, 1);
          this.plugin.queueSave();
        })
      );
    });
  }
}

module.exports = class RightClickMenu extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULTS, await this.loadData());
    for (const k of ['pinned', 'hiddenItems', 'knownItems']) {
      if (!Array.isArray(this.settings[k])) this.settings[k] = [];
    }
    if (this.settings.lang !== 'en') this.settings.lang = 'zh';

    // Drop dynamic labels captured by older versions so data.json stops growing.
    this.settings.knownItems = this.settings.knownItems.filter((l) => !isDynamic(l));
    this.settings.hiddenItems = this.settings.hiddenItems.filter((l) => !isDynamic(l));
    this.saveTimer = null;

    this.registerEvent(
      this.app.workspace.on('editor-menu', (menu) => {
        this.processMenu(menu);

        const usable = this.settings.pinned
          .map((id) => this.app.commands.commands[id])
          .filter(Boolean);
        if (!usable.length) return;
        if (this.settings.separate) menu.addSeparator();
        this.renderPinned(menu, usable);
      })
    );

    this.addSettingTab(new MenuTab(this.app, this));
  }

  onunload() {
    const injected = typeof document !== 'undefined' && document.getElementById(COLOR_STYLE_ID);
    if (injected) injected.remove();
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
      this.saveSettings();
    }
  }

  // Collect item labels and drop the hidden ones from menu.items (submenus too).
  processMenu(menu) {
    const hidden = new Set(this.settings.hiddenItems);
    const known = this.settings.knownItems;
    let changed = false;

    const collect = (label) => {
      if (!label || known.includes(label) || isDynamic(label)) return;
      if (known.length >= MAX_KNOWN) return;
      known.push(label);
      changed = true;
    };

    // Returns the item count the submenu had before filtering, so an emptied
    // submenu (all its children hidden) can be removed instead of left hollow.
    const walk = (m) => {
      if (!m || !Array.isArray(m.items)) return 0;
      const before = m.items.length;
      const kept = [];
      for (const it of m.items) {
        if (!it) continue;
        if (it.submenu) {
          const had = walk(it.submenu);
          if (had > 0 && Array.isArray(it.submenu.items) && it.submenu.items.length === 0) {
            const label = labelOf(it);
            collect(label);
            continue; // drop the now-empty submenu shell
          }
        }
        const label = labelOf(it);
        if (label) collect(label);
        if (label && hidden.has(label)) continue;
        kept.push(it);
      }
      m.items = kept;
      return before;
    };

    try {
      walk(menu);
    } catch (e) {
      console.error('[right-click-menu] failed to rewrite menu', e);
    }
    if (changed) this.queueSave();
  }

  // Entry point: flat list, one submenu for everything, or one submenu per plugin.
  renderPinned(menu, cmds) {
    try {
      this.renderPinnedUnsafe(menu, cmds);
    } catch (e) {
      console.warn('[right-click-menu] grouping failed, falling back to a flat list', e);
      for (const cmd of cmds) this.addCommandItem(menu, cmd, null);
    }
  }

  renderPinnedUnsafe(menu, cmds) {
    const mode = this.settings.groupMode;
    if (mode === 'none') {
      for (const cmd of cmds) this.addCommandItem(menu, cmd, null);
      return;
    }

    const groups = this.buildGroups(cmds, mode);
    // Scattered one-command plugins would just recreate a long flat list.
    const singles = mode === 'plugin' ? groups.filter((g) => g.cmds.length === 1) : [];
    const rest = singles.length >= 3 ? singles.map((g) => g.cmds[0]) : [];
    const queue = singles.length >= 3 ? groups.filter((g) => g.cmds.length > 1) : groups;
    if (rest.length) {
      queue.push({ name: this.label('others'), cmds: rest, color: PALETTE[1] });
    }

    for (const g of queue) {
      // A submenu holding a single command is just extra clicks.
      if (g.cmds.length === 1) {
        this.addCommandItem(menu, g.cmds[0], this.tintOf(g.color));
        continue;
      }
      menu.addItem((item) => {
        item.setTitle(g.name).setIcon('chevron-right');
        const head = this.tintOf(g.color);
        tint(item, head, true);
        const sub = item.setSubmenu ? item.setSubmenu() : null;
        if (!sub) return;
        for (const cmd of g.cmds) this.addCommandItem(sub, cmd, head);
      });
    }
  }

  buildGroups(cmds, mode) {
    if (mode === 'single') {
      return [{ name: this.label('pinnedGroup'), cmds, color: PALETTE[0] }];
    }
    // Group by the id prefix, which is the owning plugin id (editor:, quickadd:, …).
    const order = [];
    const byOwner = new Map();
    for (const cmd of cmds) {
      const owner = this.ownerOf(cmd.id);
      const key = CORE_IDS.has(owner) ? 'core' : owner;
      if (!byOwner.has(key)) {
        byOwner.set(key, []);
        order.push(key);
      }
      byOwner.get(key).push(cmd);
    }
    return order.map((owner, i) => ({
      name: this.ownerLabel(owner),
      cmds: byOwner.get(owner),
      color: PALETTE[i % PALETTE.length],
    }));
  }

  ownerOf(id) {
    const i = String(id || '').indexOf(':');
    return i > 0 ? id.slice(0, i) : 'app';
  }

  ownerLabel(owner) {
    if (owner === 'core' || CORE_IDS.has(owner)) return 'Obsidian';
    try {
      const manifest = this.app.plugins && this.app.plugins.manifests && this.app.plugins.manifests[owner];
      if (manifest && manifest.name) return manifest.name;
    } catch (e) {
      /* private registry changed: fall back to the raw id */
    }
    return owner;
  }

  label(key) {
    const dict = STR[this.settings.lang] || STR.zh;
    return dict[key] || STR.zh[key];
  }

  tintOf(color) {
    return this.settings.colorize === false ? null : color;
  }

  addCommandItem(menu, cmd, color) {
    menu.addItem((item) => {
      item
        .setTitle(nameOf(cmd))
        .setIcon(cmd.icon || 'terminal')
        .onClick(() => this.app.commands.executeCommandById(cmd.id));
      tint(item, color, false);
    });
  }

  // Menu events fire on every right-click; batch writes instead of one per item.
  queueSave() {    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveSettings();
    }, 800);
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }
};
