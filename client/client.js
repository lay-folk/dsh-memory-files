/* dsh-memory-files client bundle — 记忆管理面板、设置页与侧边栏入口 */
(function (root) {
  if (!root || !root.__ModuleLoader__ || typeof root.__ModuleLoader__.load !== 'function') return;
  root.__ModuleLoader__.load({
    id: 'dsh-memory-files',
    factory: function (require) {
      var module = { exports: {} };
      var exports = module.exports;
      var React = require('react');
      var h = React.createElement;
      var useState = React.useState;
      var useEffect = React.useEffect;
      var useRef = React.useRef;

      var RPC_CHANNEL = '/dsh-memory-files';
      var PANEL_ID = 'dsh-memory-files';
      var SETTINGS_SECTION_ID = 'dsh-memory-files';
      var appCtx = null;
      var cssInjected = false;

      // ───────────────────────── RPC / 服务 ─────────────────────────

      function lookupService(name) {
        var svc = null;
        try { if (appCtx && typeof appCtx.get === 'function') svc = appCtx.get(name) || null; } catch (e) { svc = null; }
        if (svc) return svc;
        try { if (appCtx && appCtx.reflect && typeof appCtx.reflect.get === 'function') svc = appCtx.reflect.get(name) || null; } catch (e) { svc = null; }
        if (svc) return svc;
        try { if (appCtx && name in appCtx) svc = appCtx[name] || null; } catch (e) { svc = null; }
        return svc;
      }

      function rpcCall(endpoint, payload) {
        var conn = appCtx && appCtx.connection;
        if (!conn) { try { conn = lookupService('connection'); } catch (e) { conn = null; } }
        var rpc = conn && conn.rpc;
        if (!rpc || typeof rpc.call !== 'function') {
          return Promise.reject(new Error('无法连接 DSH 宿主（RPC 不可用）'));
        }
        try {
          return Promise.resolve(rpc.call(RPC_CHANNEL, endpoint, payload || {}));
        } catch (error) {
          return Promise.reject(error);
        }
      }

      function unwrapRpc(response) {
        if (response && response.ok === true) return response.value;
        var err = response && response.error;
        var msg = (err && err.message) || (typeof response && response.error ? String(response.error) : '') || '宿主返回了错误';
        throw new Error(msg);
      }

      function errorText(error) {
        if (!error) return '未知错误';
        if (typeof error === 'string') return error;
        return error.message || String(error);
      }

      function rulesSyncFailureNote(list) {
        var failed = Array.isArray(list) ? list.filter(function (r) { return r && r.ok === false; }) : [];
        if (failed.length === 0) return '';
        return '；工作区规则刷新失败：' + failed.map(function (r) {
          return (r.folder || r.workspace || '规则') + (r.error ? '（' + r.error + '）' : '');
        }).join('；');
      }

      function openMemoryPanel() {
        refreshOverview().catch(function () { /* surfaced via store.error */ });
        try {
          var layout = lookupService('layout');
          if (layout && typeof layout.selectPanel === 'function') { layout.selectPanel(PANEL_ID); return; }
          if (appCtx && appCtx.layout && typeof appCtx.layout.selectPanel === 'function') { appCtx.layout.selectPanel(PANEL_ID); return; }
        } catch (error) {
          try { console.error('[dsh-memory-files] open panel failed', error); } catch (e) { /* ignore */ }
        }
      }

      // ───────────────────────── 共享状态 ─────────────────────────

      var store = {
        state: { overview: null, loading: false, loaded: false, error: null },
        listeners: [],
        seq: 0,
      };

      function getStoreState() { return store.state; }

      function setStore(patch) {
        store.state = Object.assign({}, store.state, patch);
        var listeners = store.listeners.slice();
        for (var i = 0; i < listeners.length; i++) {
          try { listeners[i](); } catch (error) { /* ignore subscriber failure */ }
        }
      }

      function subscribeStore(listener) {
        store.listeners.push(listener);
        return function () {
          var index = store.listeners.indexOf(listener);
          if (index >= 0) store.listeners.splice(index, 1);
        };
      }

      function useStoreState() {
        var pair = useState(getStoreState());
        var update = pair[1];
        useEffect(function () {
          var unsubscribe = subscribeStore(function () { update(getStoreState()); });
          update(getStoreState());
          return unsubscribe;
        }, []);
        return pair[0];
      }

      function refreshOverview(options) {
        var silent = !!(options && options.silent);
        var seq = ++store.seq;
        setStore(silent ? { error: null } : { loading: true, error: null });
        return rpcCall('memory.overview', {}).then(function (response) {
          var value = unwrapRpc(response);
          if (seq !== store.seq) return value;
          setStore({ overview: value, loading: false, loaded: true, error: null });
          if (value && value.settings) setSidebarPlacement(value.settings.sidebarPosition);
          return value;
        }, function (error) {
          if (seq === store.seq) setStore({ loading: false, loaded: true, error: errorText(error) });
          throw error;
        });
      }

      function isMissingRefreshEndpoint(error) {
        var text = String((error && error.message) || error || '');
        return /no fake handler|未知接口|unknown[\s-]?endpoint/i.test(text);
      }

      function fallbackOverviewRefresh() {
        // 兼容未实现 memory.refresh 的旧版宿主：退回仅读取概览
        return refreshOverview().then(function () { return null; });
      }

      /**
       * 【刷新】按钮：先让宿主按记忆目录磁盘现状重建索引与工作区规则（memory.refresh），
       * 再用返回的最新概览更新界面；旧版宿主无该接口时退回 memory.overview。
       */
      function refreshMemory() {
        var seq = ++store.seq;
        setStore({ loading: true, error: null });
        return rpcCall('memory.refresh', {}).then(function (response) {
          if (response && response.ok === true) {
            var value = response.value;
            var overview = value && value.overview ? value.overview : null;
            if (!overview) return fallbackOverviewRefresh();
            if (seq !== store.seq) return value;
            setStore({ overview: overview, loading: false, loaded: true, error: null });
            if (overview.settings) setSidebarPlacement(overview.settings.sidebarPosition);
            return value;
          }
          var err = response && response.error;
          var code = err && err.code;
          if (code === 'not-found' || code === 'unknown-endpoint') return fallbackOverviewRefresh();
          var error = new Error((err && err.message) || '刷新失败');
          if (seq === store.seq) setStore({ loading: false, loaded: true, error: errorText(error) });
          throw error;
        }, function (error) {
          if (isMissingRefreshEndpoint(error)) return fallbackOverviewRefresh();
          if (seq === store.seq) setStore({ loading: false, loaded: true, error: errorText(error) });
          throw error;
        });
      }

      function ensureOverviewLoaded() {
        if (store.state.loaded || store.state.loading) return;
        refreshOverview().catch(function () { /* surfaced via store.error */ });
      }

      // ───────────────────────── 侧边栏入口位置 ─────────────────────────

      var currentPlacement = null;
      var sidebarEntry = null;

      function disposeSidebarEntry(entry) {
        if (!entry) return;
        entry.disposed = true;
        var called = [];
        var fns = [entry.innerDispose, entry.injectDispose];
        entry.innerDispose = null;
        entry.injectDispose = null;
        for (var i = 0; i < fns.length; i++) {
          var fn = fns[i];
          if (typeof fn !== 'function' || called.indexOf(fn) >= 0) continue;
          called.push(fn);
          try { fn(); } catch (error) { /* ignore dispose failure */ }
        }
      }

      function setSidebarPlacement(position) {
        var pos = position === 'bottom' ? 'bottom' : 'top';
        if (pos === currentPlacement) return;
        disposeSidebarEntry(sidebarEntry);
        sidebarEntry = null;
        currentPlacement = pos;
        if (!appCtx || !appCtx.slots || typeof appCtx.slots.inject !== 'function') return;
        var entry = { disposed: false, innerDispose: null, injectDispose: null };
        sidebarEntry = entry;
        try {
          var slotName = pos === 'bottom' ? 'sidebar.footer.action' : 'sidebar.panellist';
          var component = pos === 'bottom' ? MemoryFooterAction : MemorySidebarIcon;
          var order = pos === 'bottom' ? 10 : 20;
          var registerEntry = function () {
            if (entry.disposed) return function () {};
            var dispose = appCtx.slots.register({
              name: slotName,
              id: PANEL_ID,
              order: order,
              label: function () { return '记忆管理'; },
            }, component);
            entry.innerDispose = dispose;
            return dispose;
          };
          var injectDispose = appCtx.slots.inject(slotName, registerEntry);
          if (typeof injectDispose === 'function') entry.injectDispose = injectDispose;
        } catch (error) {
          try { console.error('[dsh-memory-files] sidebar entry registration failed', error); } catch (e) { /* ignore */ }
        }
      }

      // ───────────────────────── 图标与小组件 ─────────────────────────

      function MemoryIcon(props) {
        var size = props && typeof props.size === 'number' && props.size > 0 ? props.size : 16;
        return h('svg', {
          width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
          className: (props && props.className) || 'dmf-icon', 'aria-hidden': 'true',
        },
          h('path', { d: 'M4 5.5A2.5 2.5 0 0 1 6.5 3H19v16H6.5A2.5 2.5 0 0 0 4 21.5V5.5Z' }),
          h('path', { d: 'M4 21.5A2.5 2.5 0 0 0 6.5 24H19v-5' }),
          h('path', { d: 'M8 8h7' }),
          h('path', { d: 'M8 12h7' }),
          h('path', { d: 'M8 16h4' })
        );
      }

      function MemorySidebarIcon(props) {
        return h(MemoryIcon, { size: (props && typeof props.size === 'number' && props.size > 0) ? props.size : 16, className: 'dmf-side-icon' });
      }

      function MemoryFooterAction(props) {
        var wide = !props || props.wide !== false;
        return h('button', {
          type: 'button',
          className: 'dmf-footer-btn' + (wide ? ' is-wide' : ''),
          title: '记忆管理',
          'aria-label': '打开记忆管理',
          onClick: openMemoryPanel,
        },
          h(MemoryIcon, { size: 16 }),
          wide ? h('span', { className: 'dmf-footer-label' }, '记忆管理') : null
        );
      }

      function formatBytes(bytes) {
        var n = Number(bytes);
        if (!Number.isFinite(n) || n < 0) return '';
        if (n < 1024) return n + ' B';
        if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
        return (n / 1024 / 1024).toFixed(1) + ' MB';
      }

      function formatTime(ms) {
        var n = Number(ms);
        if (!Number.isFinite(n) || n <= 0) return '';
        try {
          var d = new Date(n);
          var pad = function (v) { return String(v).padStart(2, '0'); };
          return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
        } catch (e) { return ''; }
      }

      function Spinner() {
        return h('span', { className: 'dmf-spinner', 'aria-hidden': 'true' });
      }

      // ───────────────────────── 设置表单 ─────────────────────────

      function toDraft(settings) {
        var s = settings || {};
        return {
          root: typeof s.root === 'string' ? s.root : '',
          globalDir: typeof s.globalDir === 'string' ? s.globalDir : '',
          projectsDir: typeof s.projectsDir === 'string' ? s.projectsDir : '',
          workspaceRulesDir: typeof s.workspaceRulesDir === 'string' ? s.workspaceRulesDir : '',
          inject: s.inject !== false,
          workspaceRules: s.workspaceRules !== false,
          autoSync: s.autoSync === true,
          maxIndexChars: s.maxIndexChars !== undefined ? s.maxIndexChars : 60000,
          workspaceRulesMaxTriggers: s.workspaceRulesMaxTriggers !== undefined ? s.workspaceRulesMaxTriggers : 8,
          workspaceRulesMaxChars: s.workspaceRulesMaxChars !== undefined ? s.workspaceRulesMaxChars : 30000,
          sidebarPosition: s.sidebarPosition === 'bottom' ? 'bottom' : 'top',
        };
      }

      function CheckField(props) {
        return h('label', { className: 'dmf-check' },
          h('input', {
            type: 'checkbox',
            checked: !!props.checked,
            onChange: function (event) { props.onChange(event.target.checked); },
          }),
          h('span', { className: 'dmf-check-body' },
            h('span', { className: 'dmf-check-title' }, props.label),
            props.desc ? h('span', { className: 'dmf-field-help' }, props.desc) : null
          )
        );
      }

      function SettingsForm(props) {
        var state = useStoreState();
        var overview = state.overview;
        var settings = overview ? overview.settings : null;
        var settingsSig = settings ? JSON.stringify(settings) : '';

        var draftState = useState(null);
        var draft = draftState[0];
        var setDraft = draftState[1];
        var dirtyState = useState(false);
        var dirty = dirtyState[0];
        var setDirty = dirtyState[1];
        var savingState = useState(false);
        var saving = savingState[0];
        var setSaving = savingState[1];
        var errorState = useState(null);
        var error = errorState[0];
        var setError = errorState[1];
        var noticeState = useState(null);
        var notice = noticeState[0];
        var setNotice = noticeState[1];
        var modalState = useState(null);
        var modal = modalState[0];
        var setModal = modalState[1];
        var modalErrorState = useState(null);
        var modalError = modalErrorState[0];
        var setModalError = modalErrorState[1];
        var pickingState = useState(null);
        var picking = pickingState[0];
        var setPicking = pickingState[1];
        var dirtyRef = useRef(false);
        dirtyRef.current = dirty;

        useEffect(function () { ensureOverviewLoaded(); }, []);

        useEffect(function () {
          if (!settings) return;
          // 用户已修改但未保存时，后台概览刷新不得覆盖草稿。
          if (dirtyRef.current || saving) return;
          setDraft(toDraft(settings));
          setDirty(false);
        }, [settingsSig]);

        if (!overview || !draft) {
          return h('div', { className: 'dmf-settings' },
            state.error
              ? h('div', { className: 'dmf-banner is-error' },
                  h('span', null, '加载设置失败：' + state.error),
                  h('button', { type: 'button', className: 'dmf-btn', onClick: function () { refreshOverview().catch(function () {}); } }, '重试')
                )
              : h('div', { className: 'dmf-empty' }, h(Spinner), h('span', null, '正在读取设置…'))
          );
        }

        var roots = overview.roots || {};
        var defaults = overview.defaults || {};
        var joinPath = function (base, name) {
          if (!base) return '';
          var trimmed = String(base).replace(/[\\/]+$/, '');
          if (trimmed === '') return '/' + name;
          var sep = trimmed.indexOf('/') >= 0 && trimmed.indexOf('\\') < 0 ? '/' : '\\';
          return trimmed + sep + name;
        };
        var update = function (key, value) {
          var next = Object.assign({}, draft);
          if (key === 'root') {
            var oldRoot = typeof draft.root === 'string' ? draft.root.trim() : '';
            var newRoot = typeof value === 'string' ? value.trim() : '';
            var subKeys = [['globalDir', 'global'], ['projectsDir', 'projects'], ['workspaceRulesDir', 'workspace-rules']];
            for (var i = 0; i < subKeys.length; i++) {
              var subKey = subKeys[i][0];
              var subName = subKeys[i][1];
              var current = typeof draft[subKey] === 'string' ? draft[subKey].trim() : '';
              // 仅当子目录原本跟随旧根目录的默认子目录时，才随根目录输入一起联动更新。
              if (current === '' || (oldRoot && current === joinPath(oldRoot, subName))) {
                next[subKey] = newRoot ? joinPath(newRoot, subName) : '';
              }
            }
          }
          next[key] = value;
          setDraft(next);
          setDirty(true);
          setError(null);
          setNotice(null);
        };

        function applySaveResult(result) {
          if (result && result.needsDecision && result.plan) {
            setModal({ plan: result.plan });
            setModalError(null);
            return false;
          }
          if (!result || !result.saved) {
            setError('保存失败：宿主返回了未知结果');
            return false;
          }
          setModal(null);
          setModalError(null);
          if (result.settings) setDraft(toDraft(result.settings));
          setDirty(false);
          if (result.overview) {
            setStore({ overview: result.overview, loaded: true, loading: false, error: null });
          } else {
            refreshOverview().catch(function () {});
          }
          if (result.settings && result.settings.sidebarPosition) setSidebarPlacement(result.settings.sidebarPosition);
          var migrated = result.migrated;
          var refreshed = result.rulesRefreshed;
          var refreshedCount = Array.isArray(refreshed) ? refreshed.filter(function (item) { return item && item.ok; }).length : 0;
          var refreshNote = refreshedCount > 0 ? '已刷新 ' + refreshedCount + ' 份已有工作区规则的目录路径。' : '';
          if (result.rulesRefreshWarning) refreshNote += result.rulesRefreshWarning;
          if (migrated && Array.isArray(migrated.items) && migrated.items.length > 0) {
            var totalFiles = 0;
            var totalCopies = 0;
            for (var i = 0; i < migrated.items.length; i++) {
              totalFiles += Number(migrated.items[i].fileCount) || 0;
              totalCopies += Number(migrated.items[i].copyCount) || 0;
            }
            var text = '设置已保存，已迁移 ' + migrated.items.length + ' 个目录（共 ' + totalFiles + ' 个文件，本次复制 ' + totalCopies + ' 个）。';
            if (migrated.warning || result.rulesRefreshWarning) {
              setNotice({ tone: 'warn', text: text + refreshNote + (migrated.warning || '') });
            } else {
              setNotice({ tone: 'ok', text: text + refreshNote });
            }
          } else if (result.rulesRefreshWarning) {
            setNotice({ tone: 'warn', text: '设置已保存并生效。' + refreshNote });
          } else {
            setNotice({ tone: 'ok', text: '设置已保存并生效。' + refreshNote });
          }
          return true;
        }

        function submit(decision) {
          if (!draft || saving) return;
          var payload = Object.assign({}, draft);
          payload.maxIndexChars = Number(payload.maxIndexChars);
          payload.workspaceRulesMaxTriggers = Number(payload.workspaceRulesMaxTriggers);
          payload.workspaceRulesMaxChars = Number(payload.workspaceRulesMaxChars);
          setSaving(true);
          setError(null);
          setNotice(null);
          if (modal) setModalError(null);
          rpcCall('memory.settings.save', { settings: payload, decision: decision })
            .then(unwrapRpc)
            .then(function (result) {
              setSaving(false);
              applySaveResult(result);
            }, function (err) {
              setSaving(false);
              var message = errorText(err);
              if (decision && modal) setModalError(message);
              else setError(message);
            });
        }

        function resetDefaults() {
          var base = toDraft(Object.assign({}, toDraft(defaults)));
          setDraft(base);
          setDirty(true);
          setNotice(null);
          setError(null);
        }

        function folderPicker() {
          var desktop = typeof globalThis !== 'undefined' ? globalThis.__DSH_DIRECTORY_PICKER__ : undefined;
          if (desktop && typeof desktop.pick === 'function') {
            return function () { return desktop.pick(); };
          }
          var workspace = lookupService('uiWorkspace');
          if (workspace && typeof workspace.pickDirectory === 'function') {
            return function () { return workspace.pickDirectory(); };
          }
          return null;
        }

        function chooseFolder(key) {
          var pick = folderPicker();
          if (!pick) {
            setError('当前环境不支持选择文件夹，请直接输入路径');
            return;
          }
          setPicking(key);
          setError(null);
          setNotice(null);
          Promise.resolve()
            .then(function () { return pick(); })
            .then(function (picked) {
              setPicking(null);
              if (typeof picked === 'string' && picked.length > 0) {
                update(key, picked);
              }
            }, function (err) {
              setPicking(null);
              setError('选择文件夹失败：' + errorText(err));
            });
        }

        var pathField = function (key, label, hint, placeholder) {
          var choosing = picking === key;
          return h('div', { className: 'dmf-field' },
            h('label', { className: 'dmf-label', htmlFor: 'dmf-setting-' + key }, label),
            h('div', { className: 'dmf-path-row' },
              h('input', {
                id: 'dmf-setting-' + key,
                type: 'text',
                className: 'dmf-input is-mono',
                value: draft[key],
                placeholder: placeholder || '',
                spellCheck: false,
                onChange: function (event) { update(key, event.target.value); },
              }),
              h('button', {
                type: 'button',
                className: 'dmf-btn dmf-path-pick',
                disabled: choosing || !!picking,
                onClick: function () { chooseFolder(key); },
              }, choosing ? '选择中…' : '选择文件夹')
            ),
            h('div', { className: 'dmf-field-help' }, hint)
          );
        };

        var numberField = function (key, label, min, max, hint) {
          return h('div', { className: 'dmf-field' },
            h('label', { className: 'dmf-label', htmlFor: 'dmf-setting-' + key }, label),
            h('input', {
              id: 'dmf-setting-' + key,
              type: 'number',
              className: 'dmf-input is-number',
              min: min, max: max, step: 1,
              value: draft[key],
              onChange: function (event) { update(key, event.target.value === '' ? '' : Number(event.target.value)); },
            }),
            h('div', { className: 'dmf-field-help' }, hint)
          );
        };

        var modalContent = null;
        if (modal && modal.plan) {
          var plan = modal.plan;
          var items = Array.isArray(plan.items) ? plan.items : [];
          modalContent = h('div', { className: 'dmf-modal-backdrop', role: 'presentation' },
            h('div', { className: 'dmf-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': '迁移记忆文件' },
              h('div', { className: 'dmf-modal-title' }, '是否迁移已有记忆文件？'),
              h('div', { className: 'dmf-modal-desc' },
                '你修改了记忆目录位置，旧目录中仍有文件。迁移会把旧目录内容复制到新目录并逐字节校验，校验通过后删除旧目录；也可以选择仅切换路径而不迁移，旧目录保持不动。'
              ),
              h('div', { className: 'dmf-migrate-list' },
                items.map(function (item, index) {
                  return h('div', { className: 'dmf-migrate-item', key: item.key || index },
                    h('div', { className: 'dmf-migrate-label' },
                      h('span', { className: 'dmf-migrate-name' }, item.label || item.key || '目录'),
                      h('span', { className: 'dmf-migrate-count' }, (item.fileCount || 0) + ' 个文件')
                    ),
                    h('div', { className: 'dmf-migrate-path' }, h('span', { className: 'dmf-migrate-from' }, '从 '), h('code', null, item.from)),
                    h('div', { className: 'dmf-migrate-path' }, h('span', { className: 'dmf-migrate-to' }, '到 '), h('code', null, item.to)),
                    item.canMigrate === false
                      ? h('div', { className: 'dmf-migrate-conflict' },
                          '目标位置存在冲突，不能自动迁移：' + ((item.conflicts || []).slice(0, 3).join('、') || '存在同名不同内容文件')
                        )
                      : null
                  );
                })
              ),
              plan.canMigrate === false
                ? h('div', { className: 'dmf-banner is-warn' }, '存在冲突的目录无法自动迁移，请选择“仅切换，不迁移”或更换目标路径后再试。')
                : null,
              modalError ? h('div', { className: 'dmf-banner is-error' }, modalError) : null,
              h('div', { className: 'dmf-modal-actions' },
                h('button', {
                  type: 'button',
                  className: 'dmf-btn dmf-btn-primary',
                  disabled: saving || plan.canMigrate === false,
                  onClick: function () { submit('migrate'); },
                }, saving ? '处理中…' : '迁移并保存'),
                h('button', {
                  type: 'button',
                  className: 'dmf-btn',
                  disabled: saving,
                  onClick: function () { submit('keep'); },
                }, '仅切换，不迁移'),
                h('button', {
                  type: 'button',
                  className: 'dmf-btn dmf-btn-ghost',
                  disabled: saving,
                  onClick: function () { if (!saving) { setModal(null); setModalError(null); } },
                }, '取消')
              )
            )
          );
        }

        return h('div', { className: 'dmf-settings' + (props.embedded ? ' is-embedded' : '') },
          props.embedded ? null : h('div', { className: 'dmf-settings-head' },
            h(MemoryIcon, { size: 22 }),
            h('div', null,
              h('div', { className: 'dmf-settings-title' }, '记忆管理'),
              h('div', { className: 'dmf-settings-desc' }, '管理记忆文件目录、自动同步、上下文注入与侧边栏入口位置。')
            )
          ),

          error ? h('div', { className: 'dmf-banner is-error' }, h('span', null, error)) : null,
          notice ? h('div', { className: 'dmf-banner ' + (notice.tone === 'warn' ? 'is-warn' : 'is-ok') }, h('span', null, notice.text)) : null,

          h('section', { className: 'dmf-card' },
            h('div', { className: 'dmf-card-title' }, '记忆目录'),
            h('div', { className: 'dmf-card-desc' }, '所有记忆文件都以 Markdown 保存。填写记忆根目录后会自动创建 global、projects、workspace-rules 三个子目录，保存后三个实际目录路径会回写到下方输入框；也可以手动指定子目录或点击“选择文件夹”，但必须位于根目录之内。修改目录后点击“保存设置”，若旧目录中存在记忆文件，会先询问是否整体迁移。'),
            pathField('root', '记忆根目录', '留空使用默认位置。当前生效：' + (roots.root || '—'), '留空使用默认根目录'),
            pathField('globalDir', '全局记忆目录', '留空自动使用根目录下的 global 子目录；当前生效：' + (roots.globalDir || '—'), '留空自动派生（根目录\\global）'),
            pathField('projectsDir', '项目记忆目录', '留空自动使用根目录下的 projects 子目录；当前生效：' + (roots.projectsDir || '—'), '留空自动派生（根目录\\projects）'),
            pathField('workspaceRulesDir', '工作区规则目录', '留空自动使用根目录下的 workspace-rules 子目录；当前生效：' + (roots.workspaceRulesDir || '—'), '留空自动派生（根目录\\workspace-rules）'),
            h('div', { className: 'dmf-field-help' }, '每个工作区在 workspace-rules 下以“项目标题-工作区 ID”独立保存 rules.md 与 state.json；三个目录必须位于根目录之内且不能互相重叠。切换根目录时，仍为默认子目录的路径会自动跟随新根目录，三类数据会一起迁移。')
          ),

          h('section', { className: 'dmf-card' },
            h('div', { className: 'dmf-card-title' }, '注入与自动同步'),
            h(CheckField, {
              checked: draft.inject,
              onChange: function (value) { update('inject', value); },
              label: '向会话注入记忆索引',
              desc: '每轮会话自动注入全局与当前项目的 MEMORY.md 索引（不注入各记忆正文）。',
            }),
            h(CheckField, {
              checked: draft.workspaceRules,
              onChange: function (value) { update('workspaceRules', value); },
              label: '启用工作区规则',
              desc: '按工作区在“项目标题-工作区 ID”独立目录生成并注入强制遵守的 rules.md 索引。',
            }),
            h(CheckField, {
              checked: draft.autoSync,
              onChange: function (value) { update('autoSync', value); },
              label: '自动同步工作区规则',
              desc: '关闭时不主动同步：memory_write / memory_forget 不会主动刷新 rules.md，新会话也不会自动重写规则文件。',
            }),
            h('div', { className: 'dmf-field-grid' },
              numberField('maxIndexChars', '索引注入最大字符数', 1000, 200000, '注入 MEMORY.md 索引与工作区规则时的读取上限，范围 1000–200000。'),
              numberField('workspaceRulesMaxTriggers', '每条记忆最多触发词数', 1, 20, '生成工作区规则时每条记忆提取/保留的触发词上限，范围 1–20。'),
              numberField('workspaceRulesMaxChars', '工作区规则读取字符上限', 1000, 200000, '注入工作区 rules.md 时的最大读取字符数，范围 1000–200000。')
            )
          ),

          h('section', { className: 'dmf-card' },
            h('div', { className: 'dmf-card-title' }, '侧边栏入口'),
            h('div', { className: 'dmf-field' },
              h('span', { className: 'dmf-label' }, '记忆管理入口位置'),
              h('div', { className: 'dmf-seg', role: 'radiogroup', 'aria-label': '侧边栏入口位置' },
                h('button', {
                  type: 'button', role: 'radio', 'aria-checked': draft.sidebarPosition === 'top',
                  className: 'dmf-seg-btn' + (draft.sidebarPosition === 'top' ? ' is-on' : ''),
                  onClick: function () { if (draft.sidebarPosition !== 'top') update('sidebarPosition', 'top'); },
                }, '上面（全局面板区）'),
                h('button', {
                  type: 'button', role: 'radio', 'aria-checked': draft.sidebarPosition === 'bottom',
                  className: 'dmf-seg-btn' + (draft.sidebarPosition === 'bottom' ? ' is-on' : ''),
                  onClick: function () { if (draft.sidebarPosition !== 'bottom') update('sidebarPosition', 'bottom'); },
                }, '下面（侧边栏底部）')
              ),
              h('div', { className: 'dmf-field-help' }, '“上面”把“记忆管理”放在左侧栏的全局面板列表里；“下面”放在左侧栏底部操作区（设置按钮上方）。保存后立即生效。')
            )
          ),

          h('div', { className: 'dmf-settings-actions' },
            h('button', {
              type: 'button', className: 'dmf-btn dmf-btn-primary', disabled: saving || !dirty,
              onClick: function () { submit(undefined); },
            }, saving ? '保存中…' : '保存设置'),
            h('button', {
              type: 'button', className: 'dmf-btn', disabled: saving,
              onClick: resetDefaults,
            }, '恢复默认值'),
            dirty ? h('span', { className: 'dmf-dirty-hint' }, '有未保存的更改') : null
          ),
          modalContent
        );
      }

      function SettingsSection() {
        return h('div', { className: 'dmf-settings-page' }, h(SettingsForm, {}));
      }

      // ───────────────────────── 记忆浏览面板 ─────────────────────────

      function toFilePayload(sel) {
        if (!sel) return null;
        if (sel.type === 'global') {
          return sel.file === 'MEMORY.md'
            ? { kind: 'global-index' }
            : { kind: 'global-entry', file: sel.file };
        }
        if (sel.type === 'project') {
          return sel.file === 'MEMORY.md'
            ? { kind: 'project-index', slug: sel.slug }
            : { kind: 'project-entry', slug: sel.slug, file: sel.file };
        }
        if (sel.type === 'rules') return { kind: 'rules-file', folder: sel.folder, file: sel.file };
        return null;
      }

      function selKeyOf(sel) {
        if (!sel) return '';
        return sel.type + '|' + (sel.slug || sel.folder || '') + '|' + (sel.file || '');
      }

      function FileRow(props) {
        var active = !!props.active;
        return h('button', {
          type: 'button',
          className: 'dmf-file-row' + (active ? ' is-active' : ''),
          title: props.title || props.label,
          onClick: props.onClick,
        },
          h('span', { className: 'dmf-file-row-main' },
            h('span', { className: 'dmf-file-row-name' }, props.label),
            props.subtitle ? h('span', { className: 'dmf-file-row-sub' }, props.subtitle) : null
          )
        );
      }

      function ImportPanel(props) {
        var overview = props.overview || {};
        var projects = Array.isArray(overview.projects) ? overview.projects : [];
        var sourceState = useState({ loading: true, error: null, data: null });
        var sources = sourceState[0];
        var setSources = sourceState[1];
        var dirState = useState('');
        var dir = dirState[0];
        var setDir = dirState[1];
        var scanState = useState({ loading: false, error: null, data: null });
        var scan = scanState[0];
        var setScan = scanState[1];
        var selState = useState({});
        var sel = selState[0];
        var setSel = selState[1];
        var scopeState = useState('global');
        var scope = scopeState[0];
        var setScope = scopeState[1];
        var slugState = useState('');
        var slug = slugState[0];
        var setSlug = slugState[1];
        var newModeState = useState(false);
        var newMode = newModeState[0];
        var setNewMode = newModeState[1];
        var newTitleState = useState('');
        var newTitle = newTitleState[0];
        var setNewTitle = newTitleState[1];
        var newDirState = useState('');
        var newMainDir = newDirState[0];
        var setNewMainDir = newDirState[1];
        var adaptState = useState(true);
        var adapt = adaptState[0];
        var setAdapt = adaptState[1];
        var overwriteState = useState(false);
        var overwrite = overwriteState[0];
        var setOverwrite = overwriteState[1];
        var runState = useState({ running: false, error: null, result: null });
        var run = runState[0];
        var setRun = runState[1];
        var manualScanSeq = useRef(0);

        var sanitizeSlug = function (value) {
          var text = String(value || '').trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 100);
          return text || 'qoder-import';
        };

        var scanDirectory = function (directory) {
          var seq = ++manualScanSeq.current;
          setScan({ loading: true, error: null, data: null });
          setSel({});
          setRun({ running: false, error: null, result: null });
          rpcCall('memory.import.scan', { dir: directory }).then(unwrapRpc).then(function (value) {
            if (seq !== manualScanSeq.current) return;
            var nextSel = {};
            var files = Array.isArray(value && value.files) ? value.files : [];
            for (var i = 0; i < files.length; i++) nextSel[files[i].file] = true;
            setSel(nextSel);
            setScan({ loading: false, error: null, data: value });
          }, function (err) {
            if (seq !== manualScanSeq.current) return;
            setScan({ loading: false, error: errorText(err), data: null });
          });
        };

        var pickSource = function (src) {
          setDir(src.dir);
          if (src.kind === 'global') {
            setScope('global');
            setNewMode(false);
          } else {
            var nextSlug = sanitizeSlug(src.sourceSlug || '');
            var exists = projects.some(function (p) { return p.slug === nextSlug; });
            setScope('project');
            setSlug(nextSlug);
            setNewMode(!exists);
            setNewTitle(String(src.label || nextSlug).replace(/^Qoder\s*·\s*(项目记忆|工作区记忆)\s*·\s*/, '') || nextSlug);
            setNewMainDir('');
          }
          scanDirectory(src.dir);
        };

        useEffect(function () {
          var alive = true;
          rpcCall('memory.import.sources', {}).then(unwrapRpc).then(function (value) {
            if (alive) setSources({ loading: false, error: null, data: value });
          }, function (err) {
            if (alive) setSources({ loading: false, error: errorText(err), data: null });
          });
          return function () { alive = false; };
        }, []);

        var files = (scan.data && Array.isArray(scan.data.files)) ? scan.data.files : [];
        var selectedFiles = files.filter(function (f) { return !!sel[f.file]; }).map(function (f) { return f.file; });
        var allSelected = files.length > 0 && selectedFiles.length === files.length;
        var toggleFile = function (name) {
          setSel(function (prev) {
            var next = Object.assign({}, prev);
            next[name] = !prev[name];
            return next;
          });
        };
        var toggleAll = function () {
          var next = {};
          if (!allSelected) {
            for (var i = 0; i < files.length; i++) next[files[i].file] = true;
          }
          setSel(next);
        };

        var targetValid = scope === 'global' || (slug !== '' && (!newMode || newTitle.trim() !== ''));
        var canRun = !run.running && !scan.loading && selectedFiles.length > 0 && targetValid;

        var doImport = function () {
          if (!canRun) return;
          var target = scope === 'global'
            ? { scope: 'global' }
            : (newMode
                ? { scope: 'project', slug: slug, create: true, title: newTitle.trim(), mainDirectory: newMainDir.trim() }
                : { scope: 'project', slug: slug });
          setRun({ running: true, error: null, result: null });
          rpcCall('memory.import.run', {
            sourceDir: dir,
            files: selectedFiles,
            mode: adapt ? 'import' : 'copy',
            target: target,
            options: { adapt: adapt, overwrite: overwrite },
          }).then(unwrapRpc).then(function (value) {
            setRun({ running: false, error: null, result: value });
            if (value && value.overview) {
              store.seq += 1;
              setStore({ overview: value.overview, loading: false, loaded: true, error: null });
              if (value.overview.settings) setSidebarPlacement(value.overview.settings.sidebarPosition);
            }
            refreshOverview().catch(function () {});
          }, function (err) {
            setRun({ running: false, error: errorText(err), result: null });
          });
        };

        var sourceList = [];
        var sourceData = sources.data && Array.isArray(sources.data.sources) ? sources.data.sources : [];
        if (sources.loading) {
          sourceList.push(h('div', { key: 'loading', className: 'dmf-empty' }, h(Spinner), h('span', null, '正在查找本机记忆来源…')));
        } else if (sources.error) {
          sourceList.push(h('div', { key: 'err', className: 'dmf-banner is-error' }, '读取本机来源失败：' + sources.error));
        } else if (sourceData.length === 0) {
          sourceList.push(h('div', { key: 'none', className: 'dmf-empty' }, '未自动发现 Qoder 记忆目录；可在下方手动填写来源目录。'));
        } else {
          for (var si = 0; si < sourceData.length; si++) {
            var src = sourceData[si];
            sourceList.push(h('button', {
              key: src.id,
              type: 'button',
              className: 'dmf-import-source' + (dir === src.dir ? ' is-active' : ''),
              onClick: function (item) { return function () { pickSource(item); }; }(src),
              title: src.dir,
            },
              h('span', { className: 'dmf-import-source-main' },
                h('span', { className: 'dmf-import-source-label' }, src.label),
                h('span', { className: 'dmf-import-source-path' }, src.dir)
              ),
              h('span', { className: 'dmf-count' }, String(src.fileCount))
            ));
          }
        }

        var scanSummary = null;
        if (scan.loading) {
          scanSummary = h('div', { className: 'dmf-empty' }, h(Spinner), h('span', null, '正在扫描来源目录…'));
        } else if (scan.error) {
          scanSummary = h('div', { className: 'dmf-banner is-error' }, '扫描失败：' + scan.error);
        } else if (scan.data) {
          scanSummary = h('div', { className: 'dmf-import-summary' },
            h('span', null, '共 ' + scan.data.fileCount + ' 个条目 · ' + (formatBytes(scan.data.totalBytes) || (scan.data.totalBytes + ' B'))),
            scan.data.indexExists ? h('span', { className: 'dmf-import-tag' }, '来源有索引') : null,
            files.length > 0
              ? h('button', { type: 'button', className: 'dmf-btn dmf-btn-ghost dmf-btn-small', onClick: toggleAll }, allSelected ? '取消全选' : '全选')
              : null
          );
        }

        var fileList = null;
        if (files.length > 0) {
          fileList = h('div', { className: 'dmf-import-files' },
            files.map(function (f) {
              return h('label', { key: f.file, className: 'dmf-import-file' },
                h('input', { type: 'checkbox', checked: !!sel[f.file], onChange: function () { toggleFile(f.file); } }),
                h('span', { className: 'dmf-import-file-main' },
                  h('span', { className: 'dmf-import-file-title' }, f.title || f.file),
                  h('span', { className: 'dmf-import-file-sub' }, f.file + ' · ' + (formatBytes(f.size) || (f.size + ' B')) + (f.triggers && f.triggers.length > 0 ? ' · 触发词 ' + f.triggers.length : '')),
                  f.description ? h('span', { className: 'dmf-import-file-desc' }, f.description) : null
                )
              );
            })
          );
        }

        var projectSelect = null;
        if (scope === 'project') {
          projectSelect = h('div', { className: 'dmf-field' },
            h('label', { className: 'dmf-label' }, '目标 DSH 项目记忆'),
            h('select', {
              className: 'dmf-input',
              value: newMode ? '__new__' : slug,
              onChange: function (event) {
                var value = event.target.value;
                if (value === '__new__') {
                  setNewMode(true);
                  if (!slug) setSlug(sanitizeSlug(((dir.split(/[\\/]/).filter(Boolean).pop()) || '').replace(/^workspace$/, '')));
                } else {
                  setNewMode(false);
                  setSlug(value);
                }
              },
            },
              projects.map(function (p) {
                return h('option', { key: p.slug, value: p.slug }, (p.title || p.slug) + '（' + p.slug + '）');
              }),
              h('option', { value: '__new__' }, '＋ 新建 DSH 项目记忆…')
            ),
            newMode
              ? h('div', { className: 'dmf-import-new' },
                  h('div', { className: 'dmf-field' },
                    h('label', { className: 'dmf-label' }, '新项目名称'),
                    h('input', { className: 'dmf-input', value: newTitle, onChange: function (e) { setNewTitle(e.target.value); }, placeholder: '例如：709 MES/WMS' })
                  ),
                  h('div', { className: 'dmf-field' },
                    h('label', { className: 'dmf-label' }, '新项目主目录（可留空）'),
                    h('input', { className: 'dmf-input is-mono', value: newMainDir, onChange: function (e) { setNewMainDir(e.target.value); }, placeholder: '例如：E:\\DeepSeekHarness\\709' })
                  ),
                  h('div', { className: 'dmf-field' },
                    h('label', { className: 'dmf-label' }, '项目目录标识（slug）'),
                    h('input', { className: 'dmf-input is-mono', value: slug, onChange: function (e) { setSlug(e.target.value); } })
                  ),
                  h('div', { className: 'dmf-field-help' }, '将新建 DSH 项目记忆目录，并写入项目元数据；后续工作区规则也会为该项目生成。')
                )
              : null
          );
        }

        var resultNode = null;
        if (run.error) {
          resultNode = h('div', { className: 'dmf-banner is-error' }, '导入失败：' + run.error);
        } else if (run.result) {
          var res = run.result;
          var c = res.counts || {};
          resultNode = h('div', { className: 'dmf-import-result' },
            h('div', { className: 'dmf-banner is-ok' },
              '导入完成：新建 ' + (c.created || 0) + ' · 更新 ' + (c.updated || 0) + ' · 未变更 ' + (c.unchanged || 0) + ' · 跳过 ' + (c.skipped || 0) + ' · 失败 ' + (c.failed || 0)
            ),
            h('div', { className: 'dmf-import-result-meta' },
              '目标：' + (res.target && res.target.label) + ' — ' + (res.target && res.target.dir)
            ),
            Array.isArray(res.rulesSynced) && res.rulesSynced.length > 0
              ? h('div', { className: 'dmf-import-result-meta' },
                  '工作区规则：' + res.rulesSynced.map(function (r) {
                    return (r.workspace || '工作区') + (r.ok ? ' 已刷新' : ' 未刷新' + (r.error ? '（' + r.error + '）' : ''));
                  }).join('；')
                )
              : null,
            h('div', { className: 'dmf-import-files' },
              (res.results || []).map(function (r) {
                var label = r.status === 'created' ? '新建' : r.status === 'updated' ? '更新' : r.status === 'unchanged' ? '未变' : r.status === 'skipped' ? '跳过' : '失败';
                return h('div', { key: r.file, className: 'dmf-import-result-row' },
                  h('span', { className: 'dmf-import-result-badge is-' + r.status }, label),
                  h('span', { className: 'dmf-import-file-main' },
                    h('span', { className: 'dmf-import-file-title' }, r.title || r.file),
                    h('span', { className: 'dmf-import-file-sub' }, r.file + (r.reason ? ' · ' + r.reason : ''))
                  )
                );
              })
            )
          );
        }

        return h('div', { className: 'dmf-content dmf-content-settings' },
          h('div', { className: 'dmf-settings' },
            h('div', { className: 'dmf-card' },
              h('div', { className: 'dmf-card-title' }, '1. 选择记忆来源'),
              h('div', { className: 'dmf-card-desc' }, '从 Qoder 等 Markdown 记忆目录导入到 DSH 记忆目录。导入时会按 DSH 格式重建 frontmatter 与索引，并刷新受影响的工作区规则。'),
              h('div', { className: 'dmf-import-sources' }, sourceList),
              h('div', { className: 'dmf-import-dir-row' },
                h('input', {
                  className: 'dmf-input is-mono',
                  value: dir,
                  onChange: function (e) {
                    setDir(e.target.value);
                    // 来源目录改动后，旧目录的扫描结果与勾选不再可信，必须清空并作废在途扫描。
                    if (run.running) return;
                    manualScanSeq.current += 1;
                    if (scan.data || scan.error || scan.loading) {
                      setScan({ loading: false, error: null, data: null });
                      setSel({});
                      setRun({ running: false, error: null, result: null });
                    }
                  },
                  placeholder: '来源目录，例如 C:\\Users\\<用户>\\.qoder-cn\\memory',
                }),
                h('button', {
                  type: 'button',
                  className: 'dmf-btn',
                  disabled: dir.trim() === '' || scan.loading,
                  onClick: function () { scanDirectory(dir.trim()); },
                }, scan.loading ? '扫描中…' : '扫描目录')
              ),
              scanSummary,
              fileList
            ),
            h('div', { className: 'dmf-card' },
              h('div', { className: 'dmf-card-title' }, '2. 选择 DSH 目标'),
              h('div', { className: 'dmf-field' },
                h('label', { className: 'dmf-label' }, '目标范围'),
                h('div', { className: 'dmf-seg' },
                  h('button', { type: 'button', className: 'dmf-seg-btn' + (scope === 'global' ? ' is-on' : ''), onClick: function () { setScope('global'); } }, '全局记忆'),
                  h('button', { type: 'button', className: 'dmf-seg-btn' + (scope === 'project' ? ' is-on' : ''), onClick: function () { setScope('project'); setNewMode(projects.length === 0); } }, '项目记忆')
                )
              ),
              projectSelect,
              h('div', { className: 'dmf-field' },
                h('div', { className: 'dmf-check' },
                  h('input', { id: 'dmf-import-adapt', type: 'checkbox', checked: adapt, onChange: function (e) { setAdapt(e.target.checked); } }),
                  h('label', { className: 'dmf-check-body', htmlFor: 'dmf-import-adapt' },
                    h('span', { className: 'dmf-check-title' }, '按 DSH 格式适配内容'),
                    h('span', { className: 'dmf-field-help' }, '重写 frontmatter、重建索引；并把 Qoder 记忆目录路径改写为对应的 DSH 记忆目录。关闭则原样复制。')
                  )
                )
              ),
              h('div', { className: 'dmf-field' },
                h('div', { className: 'dmf-check' },
                  h('input', { id: 'dmf-import-overwrite', type: 'checkbox', checked: overwrite, onChange: function (e) { setOverwrite(e.target.checked); } }),
                  h('label', { className: 'dmf-check-body', htmlFor: 'dmf-import-overwrite' },
                    h('span', { className: 'dmf-check-title' }, '覆盖目标已存在的同名文件'),
                    h('span', { className: 'dmf-field-help' }, '未勾选时，同名且内容不同的条目会被跳过；内容一致的条目不重复写入。')
                  )
                )
              )
            ),
            h('div', { className: 'dmf-card' },
              h('div', { className: 'dmf-card-title' }, '3. 导入'),
              h('div', { className: 'dmf-import-summary' },
                h('span', null, '已选 ' + selectedFiles.length + ' / ' + files.length + ' 个条目'),
                h('span', null, adapt ? '模式：适配导入' : '模式：原样复制')
              ),
              run.error ? resultNode : null,
              !run.error && run.result ? resultNode : null,
              h('div', { className: 'dmf-settings-actions' },
                h('button', { type: 'button', className: 'dmf-btn', disabled: run.running, onClick: props.onCancel }, '返回记忆浏览'),
                h('button', { type: 'button', className: 'dmf-btn dmf-btn-primary', disabled: !canRun, onClick: doImport }, run.running ? '导入中…' : '导入选中条目')
              )
            )
          )
        );
      }

      function MemoryMainPanel(props) {
        var state = useStoreState();
        var overview = state.overview;
        var viewState = useState('browse');
        var view = viewState[0];
        var setView = viewState[1];
        var selState = useState({ type: 'global', file: 'MEMORY.md' });
        var sel = selState[0];
        var setSel = selState[1];
        var fileState = useState({ loading: false, error: null, data: null });
        var file = fileState[0];
        var setFile = fileState[1];
        var tickState = useState(0);
        var tick = tickState[0];
        var setTick = tickState[1];
        var editState = useState({ active: false, text: '', saving: false, error: null, notice: '' });
        var edit = editState[0];
        var setEdit = editState[1];
        var fileSeqRef = useRef(0);
        var saveSeqRef = useRef(0);
        var editRef = useRef(edit);
        var fileRef = useRef(file);
        var selKeyRef = useRef('');
        var loadedKeyRef = useRef('');
        editRef.current = edit;
        fileRef.current = file;
        var rootRef = useRef(null);
        var collapsedState = useState({ global: true, projects: true, rules: true });
        var collapsed = collapsedState[0];
        var setCollapsed = collapsedState[1];
        var expandedProjectsState = useState({});
        var expandedProjects = expandedProjectsState[0];
        var setExpandedProjects = expandedProjectsState[1];
        var expandedRulesState = useState({});
        var expandedRules = expandedRulesState[0];
        var setExpandedRules = expandedRulesState[1];
        var deleteState = useState({ open: false, busy: false, error: null });
        var deleting = deleteState[0];
        var setDeleting = deleteState[1];
        var flashState = useState(null);
        var flash = flashState[0];
        var setFlash = flashState[1];
        function toggleGroup(key) {
          var next = Object.assign({}, collapsed);
          next[key] = !next[key];
          setCollapsed(next);
        }
        function toggleProject(slug) {
          setExpandedProjects(function (prev) {
            var next = Object.assign({}, prev);
            next[slug] = !next[slug];
            return next;
          });
        }
        function toggleRule(folder) {
          setExpandedRules(function (prev) {
            var next = Object.assign({}, prev);
            next[folder] = !next[folder];
            return next;
          });
        }

        useEffect(function () {
          refreshOverview().catch(function () { /* surfaced via store.error */ });
          // 仅当宿主监听到记忆目录发生新增/删除/变更时触发刷新（长轮询，不再定时轮询）。
          var stopped = false;
          var watchVersion = null;
          var timer = null;
          function scheduleRetry() {
            if (stopped) return;
            timer = setTimeout(watchLoop, 2500);
          }
          function watchLoop() {
            if (stopped) return;
            rpcCall('memory.watch', { since: watchVersion, timeoutMs: 20000 })
              .then(unwrapRpc)
              .then(function (value) {
                if (stopped) return;
                var validVersion = !!(value && typeof value.version === 'number' && isFinite(value.version));
                var changed = watchVersion !== null && !!(value && value.changed);
                if (validVersion) watchVersion = value.version;
                if (!validVersion && !changed) { scheduleRetry(); return; }
                if (!changed) { watchLoop(); return; }
                refreshOverview({ silent: true })
                  .then(function () {
                    if (stopped) return;
                    setTick(function (v) { return v + 1; });
                    // 版本号异常但确实报告了变更：刷新一次后走退避重试，避免紧循环。
                    if (validVersion) watchLoop();
                    else scheduleRetry();
                  }, scheduleRetry);
              }, scheduleRetry);
          }
          watchLoop();
          return function () {
            stopped = true;
            if (timer) clearTimeout(timer);
          };
        }, []);

        var selKey = selKeyOf(sel);
        selKeyRef.current = selKey;
        function editDirtyNow() {
          var e = editRef.current;
          var f = fileRef.current;
          return !!(e && e.active && e.text !== ((f && f.data && f.data.content) || ''));
        }
        function safeSetSel(next) {
          if (editRef.current && editRef.current.saving) return;
          if (selKeyOf(next) === selKeyOf(sel)) return;
          if (editDirtyNow() && typeof window !== 'undefined' && typeof window.confirm === 'function'
            && !window.confirm('当前文件有未保存的修改，切换后将丢失，是否继续？')) return;
          setFlash(null);
          setSel(next);
        }
        useEffect(function () {
          if (!sel) {
            loadedKeyRef.current = '';
            setFile({ loading: false, error: null, data: null });
            return;
          }
          var payload = toFilePayload(sel);
          if (!payload) return;
          // 同一文件的外部刷新（长轮询/收尾刷新）不得覆盖正在编辑的未保存内容。
          if (loadedKeyRef.current === selKey && editDirtyNow()) return;
          loadedKeyRef.current = selKey;
          var seq = ++fileSeqRef.current;
          setEdit({ active: false, text: '', saving: false, error: null, notice: '' });
          setFile({ loading: true, error: null, data: null });
          rpcCall('memory.file', payload).then(unwrapRpc).then(function (value) {
            if (seq !== fileSeqRef.current) return;
            setFile({ loading: false, error: null, data: value });
          }, function (err) {
            if (seq !== fileSeqRef.current) return;
            setFile({ loading: false, error: errorText(err), data: null });
          });
        }, [selKey, tick]);

        // 记忆文件被删除（本面板删除或外部删除）后，选中项回退到所属索引，避免继续读取已不存在的文件。
        useEffect(function () {
          var latest = store.state.overview;
          if (!latest || !sel) return;
          if (sel.type === 'global' && sel.file !== 'MEMORY.md') {
            var globalEntries = (latest.global && Array.isArray(latest.global.entries)) ? latest.global.entries : [];
            if (!globalEntries.some(function (entry) { return entry.file === sel.file; })) {
              setSel({ type: 'global', file: 'MEMORY.md' });
            }
          } else if (sel.type === 'project' && sel.file !== 'MEMORY.md') {
            var project = (Array.isArray(latest.projects) ? latest.projects : []).filter(function (p) { return p.slug === sel.slug; })[0];
            var entries = project && Array.isArray(project.entries) ? project.entries : [];
            if (!project || !entries.some(function (entry) { return entry.file === sel.file; })) {
              setSel(project ? { type: 'project', slug: sel.slug, file: 'MEMORY.md' } : { type: 'global', file: 'MEMORY.md' });
            }
          } else if (sel.type === 'project') {
            var projectExists = (Array.isArray(latest.projects) ? latest.projects : []).some(function (p) { return p.slug === sel.slug; });
            if (!projectExists) setSel({ type: 'global', file: 'MEMORY.md' });
          } else if (sel.type === 'rules') {
            var ruleDirs = Array.isArray(latest.rules) ? latest.rules : [];
            if (!ruleDirs.some(function (r) { return r.folder === sel.folder; })) {
              // 规则目录改名后优先回退到同一工作区，其余情况回退到首份规则。
              var sameWorkspace = ruleDirs.filter(function (r) {
                return (sel.workspaceId && r.workspaceId === sel.workspaceId)
                  || (!sel.workspaceId && ((sel.workspaceSlug && r.workspaceSlug === sel.workspaceSlug) || (sel.title && r.title === sel.title)));
              })[0];
              var targetRule = sameWorkspace || ruleDirs[0];
              setSel(targetRule ? { type: 'rules', folder: targetRule.folder, file: 'rules.md' } : { type: 'global', file: 'MEMORY.md' });
            }
          }
        }, [store.state.overview]);

        if (!overview) {
          return h('div', { className: 'dmf-main', ref: rootRef },
            h('div', { className: 'dmf-main-header' },
              h('div', { className: 'dmf-header-title' },
                h(MemoryIcon, { size: 20, className: 'dmf-header-icon' }),
                h('div', null,
                  h('div', { className: 'dmf-title' }, '记忆管理'),
                  h('div', { className: 'dmf-subtitle' }, '查看全局记忆、项目记忆与工作区规则')
                )
              )
            ),
            state.error
              ? h('div', { className: 'dmf-pane-pad' },
                  h('div', { className: 'dmf-banner is-error' },
                    h('span', null, '加载失败：' + state.error),
                    h('button', { type: 'button', className: 'dmf-btn', onClick: function () { refreshOverview().catch(function () {}); } }, '重试')
                  )
                )
              : h('div', { className: 'dmf-empty dmf-empty-main' }, h(Spinner), h('span', null, '正在读取记忆目录…'))
          );
        }

        var global = overview.global || { entries: [] };
        var globalEntries = Array.isArray(global.entries) ? global.entries : [];
        var projects = Array.isArray(overview.projects) ? overview.projects : [];
        var rules = Array.isArray(overview.rules) ? overview.rules : [];

        var selectModule = function (type) {
          setView('browse');
          if (type === 'global') {
            // 点击全局分组标题只折叠/展开，不把正在查看的条目强制切回索引。
            if (sel && sel.type === 'global') return;
            safeSetSel({ type: 'global', file: 'MEMORY.md' });
            return;
          }
          if (type === 'projects') {
            if (sel && sel.type === 'project' && projects.some(function (p) { return p.slug === sel.slug; })) return;
            if (projects.length > 0) safeSetSel({ type: 'project', slug: projects[0].slug, file: 'MEMORY.md' });
            else setSel(null);
            return;
          }
          if (type === 'rules') {
            if (sel && sel.type === 'rules' && rules.some(function (r) { return r.folder === sel.folder; })) return;
            if (rules.length > 0) safeSetSel({ type: 'rules', folder: rules[0].folder, workspaceId: rules[0].workspaceId, workspaceSlug: rules[0].workspaceSlug, file: 'rules.md' });
            else setSel(null);
          }
        };

        var selectProject = function (project) {
          if (sel && sel.type === 'project' && sel.slug === project.slug) {
            if (sel.file !== 'MEMORY.md') safeSetSel({ type: 'project', slug: project.slug, file: 'MEMORY.md' });
          } else {
            safeSetSel({ type: 'project', slug: project.slug, file: 'MEMORY.md' });
          }
        };

        var selectRule = function (rule) {
          if (sel && sel.type === 'rules' && sel.folder === rule.folder) {
            if (sel.file !== 'rules.md') safeSetSel({ type: 'rules', folder: rule.folder, workspaceId: rule.workspaceId, workspaceSlug: rule.workspaceSlug, file: 'rules.md' });
          } else {
            safeSetSel({ type: 'rules', folder: rule.folder, workspaceId: rule.workspaceId, workspaceSlug: rule.workspaceSlug, file: 'rules.md' });
          }
        };

        var doRefresh = function () {
          if (editRef.current && editRef.current.saving) return;
          if (editDirtyNow()) {
            if (typeof window === 'undefined' || typeof window.confirm !== 'function') return;
            if (!window.confirm('当前文件有未保存的修改，刷新将丢弃这些修改，是否继续？')) return;
            setEdit({ active: false, text: '', saving: false, error: null, notice: '' });
          }
          refreshMemory().then(function () {
            setTick(function (value) { return value + 1; });
          }, function () { /* store holds the error */ });
        };

        var importPane = h(ImportPanel, {
          overview: overview,
          onCancel: function () { setView('browse'); doRefresh(); },
        });

        var activeProject = sel && sel.type === 'project' ? projects.filter(function (p) { return p.slug === sel.slug; })[0] : null;
        var activeRule = sel && sel.type === 'rules' ? rules.filter(function (r) { return r.folder === sel.folder; })[0] : null;

        function groupHead(key, title, count, module) {
          var isCollapsed = !!(collapsed && collapsed[key]);
          var active = !!(sel && (
            (module === 'global' && sel.type === 'global') ||
            (module === 'projects' && sel.type === 'project') ||
            (module === 'rules' && sel.type === 'rules')
          ));
          return h('button', {
            type: 'button',
            className: 'dmf-group-head' + (active ? ' is-active' : '') + (isCollapsed ? ' is-collapsed' : ''),
            'aria-expanded': isCollapsed ? 'false' : 'true',
            title: isCollapsed ? '点击展开' : '点击折叠',
            onClick: function () {
              toggleGroup(key);
              selectModule(module);
            },
          },
            h('span', { className: 'dmf-group-label' },
              h('span', { className: 'dmf-group-caret', 'aria-hidden': 'true' }, isCollapsed ? '▸' : '▾'),
              h('span', { className: 'dmf-group-title' }, title)
            ),
            h('span', { className: 'dmf-count' }, String(count))
          );
        }

        var leftColumn = h('aside', { className: 'dmf-sidebar' },
          h('div', { className: 'dmf-side-scroll' },
            h('div', { className: 'dmf-group' },
              groupHead('global', '全局记忆', globalEntries.length, 'global'),
              (collapsed && collapsed.global) ? null : h('div', { className: 'dmf-group-body' },
                h(FileRow, {
                  label: 'MEMORY.md',
                  subtitle: '索引 · ' + globalEntries.length + ' 条记忆',
                  active: !!(sel && sel.type === 'global' && sel.file === 'MEMORY.md'),
                  onClick: function () { safeSetSel({ type: 'global', file: 'MEMORY.md' }); },
                }),
                globalEntries.map(function (entry) {
                  return h(FileRow, {
                    key: entry.file,
                    label: entry.title || entry.name || entry.file,
                    subtitle: entry.file + (entry.description ? ' · ' + entry.description : ''),
                    title: entry.file + '\n' + (entry.description || ''),
                    active: !!(sel && sel.type === 'global' && sel.file === entry.file),
                    onClick: function () { safeSetSel({ type: 'global', file: entry.file }); },
                  });
                })
              )
            ),

            h('div', { className: 'dmf-group' },
              groupHead('projects', '项目记忆', projects.length, 'projects'),
              (collapsed && collapsed.projects) ? null : h('div', { className: 'dmf-group-body' },
                projects.length === 0
                  ? h('div', { className: 'dmf-side-empty' }, '暂无项目记忆')
                  : projects.map(function (project) {
                      var selected = !!(sel && sel.type === 'project' && sel.slug === project.slug);
                      var nodeExpanded = !!expandedProjects[project.slug];
                      var entries = Array.isArray(project.entries) ? project.entries : [];
                      var nodeTitle = project.title || project.slug;
                      return h('div', { key: project.slug, className: 'dmf-tree-item' },
                        h('div', { className: 'dmf-project-line' },
                          h('button', {
                            type: 'button',
                            className: 'dmf-project-row dmf-node-toggle' + (selected ? ' is-active' : ''),
                            'aria-expanded': nodeExpanded ? 'true' : 'false',
                            title: (nodeExpanded ? '点击折叠' : '点击展开') + '\n' + (project.mainDirectory || project.slug) + '\n' + project.slug,
                            onClick: function () { toggleProject(project.slug); },
                          },
                            h('span', { className: 'dmf-group-caret dmf-node-caret', 'aria-hidden': 'true' }, nodeExpanded ? '▾' : '▸'),
                            h('span', { className: 'dmf-project-main' },
                              h('span', { className: 'dmf-project-title' }, nodeTitle),
                              h('span', { className: 'dmf-project-sub' }, entries.length + ' 条记忆' + (project.workspaceId ? '' : ' · 旧目录'))
                            )
                          )
                        ),
                        nodeExpanded
                          ? h('div', { className: 'dmf-sub-files' },
                              h(FileRow, {
                                label: 'MEMORY.md',
                                subtitle: '索引 · ' + entries.length + ' 条',
                                active: !!(sel && sel.type === 'project' && sel.slug === project.slug && sel.file === 'MEMORY.md'),
                                onClick: function () { safeSetSel({ type: 'project', slug: project.slug, file: 'MEMORY.md' }); },
                              }),
                              entries.map(function (entry) {
                                return h(FileRow, {
                                  key: entry.file,
                                  label: entry.title || entry.name || entry.file,
                                  subtitle: entry.file + (entry.description ? ' · ' + entry.description : ''),
                                  title: entry.file + '\n' + (entry.description || ''),
                                  active: !!(sel && sel.type === 'project' && sel.slug === project.slug && sel.file === entry.file),
                                  onClick: function () { safeSetSel({ type: 'project', slug: project.slug, file: entry.file }); },
                                });
                              })
                            )
                          : null
                      );
                    })
              )
            ),

            h('div', { className: 'dmf-group' },
              groupHead('rules', '工作区规则', rules.length, 'rules'),
              (collapsed && collapsed.rules) ? null : h('div', { className: 'dmf-group-body' },
                rules.length === 0
                  ? h('div', { className: 'dmf-side-empty' }, '暂无工作区规则')
                  : rules.map(function (rule) {
                      var selected = !!(sel && sel.type === 'rules' && sel.folder === rule.folder);
                      var nodeExpanded = !!expandedRules[rule.folder];
                      var nodeTitle = rule.title || rule.folder;
                      return h('div', { key: rule.folder, className: 'dmf-tree-item' },
                        h('div', { className: 'dmf-project-line' },
                          h('button', {
                            type: 'button',
                            className: 'dmf-project-row dmf-node-toggle' + (selected ? ' is-active' : ''),
                            'aria-expanded': nodeExpanded ? 'true' : 'false',
                            title: (nodeExpanded ? '点击折叠' : '点击展开') + '\n' + (rule.mainDirectory || rule.folder) + '\n' + rule.folder,
                            onClick: function () { toggleRule(rule.folder); },
                          },
                            h('span', { className: 'dmf-group-caret dmf-node-caret', 'aria-hidden': 'true' }, nodeExpanded ? '▾' : '▸'),
                            h('span', { className: 'dmf-project-main' },
                              h('span', { className: 'dmf-project-title' }, nodeTitle),
                              h('span', { className: 'dmf-project-sub' }, (rule.total || 0) + ' 条（全局 ' + (rule.totalGlobal || 0) + ' / 项目 ' + (rule.totalProject || 0) + '）')
                            )
                          )
                        ),
                        nodeExpanded
                          ? h('div', { className: 'dmf-sub-files' },
                              h(FileRow, {
                                label: 'rules.md',
                                subtitle: '工作区强制规则',
                                active: !!(sel && sel.type === 'rules' && sel.folder === rule.folder && sel.file === 'rules.md'),
                                onClick: function () { safeSetSel({ type: 'rules', folder: rule.folder, workspaceId: rule.workspaceId, workspaceSlug: rule.workspaceSlug, title: rule.title, file: 'rules.md' }); },
                              }),
                              h(FileRow, {
                                label: 'state.json',
                                subtitle: '规则状态记录',
                                active: !!(sel && sel.type === 'rules' && sel.folder === rule.folder && sel.file === 'state.json'),
                                onClick: function () { safeSetSel({ type: 'rules', folder: rule.folder, workspaceId: rule.workspaceId, workspaceSlug: rule.workspaceSlug, title: rule.title, file: 'state.json' }); },
                              })
                            )
                          : null
                      );
                    })
              )
            )
          )
        );

        var breadcrumb = '—';
        if (sel) {
          if (sel.type === 'global') {
            breadcrumb = '全局记忆 / ' + (sel.file === 'MEMORY.md' ? 'MEMORY.md（索引）' : sel.file);
          } else if (sel.type === 'project') {
            breadcrumb = '项目记忆 / ' + ((activeProject && (activeProject.title || activeProject.slug)) || sel.slug || '') + ' / ' + (sel.file === 'MEMORY.md' ? 'MEMORY.md（索引）' : sel.file);
          } else if (sel.type === 'rules') {
            breadcrumb = '工作区规则 / ' + ((activeRule && (activeRule.title || activeRule.folder)) || sel.folder || '') + ' / ' + sel.file;
          }
        }

        var canEdit = !!(sel && file.data && !file.data.truncated && !(sel.type === 'rules' && sel.file === 'state.json') && file.data.editable !== false);
        var canDelete = !!(sel && file.data &&
          ((sel.type === 'global' && sel.file !== 'MEMORY.md') || (sel.type === 'project' && sel.file !== 'MEMORY.md')));
        var beginEdit = function () {
          if (!canEdit || !file.data) return;
          setEdit({ active: true, text: file.data.content || '', saving: false, error: null, notice: '' });
        };
        var cancelEdit = function () {
          if (edit.saving) return;
          setEdit({ active: false, text: '', saving: false, error: null, notice: '' });
        };
        var beginDelete = function () {
          if (!canDelete || deleting.busy) return;
          setDeleting({ open: true, busy: false, error: null });
        };
        var cancelDelete = function () {
          if (deleting.busy) return;
          setDeleting({ open: false, busy: false, error: null });
        };
        var confirmDelete = function () {
          if (!canDelete || deleting.busy) return;
          var target = sel;
          var payload = toFilePayload(target);
          if (!payload) return;
          setFlash(null);
          setDeleting({ open: true, busy: true, error: null });
          rpcCall('memory.file.delete', payload).then(unwrapRpc).then(function (result) {
            setDeleting({ open: false, busy: false, error: null });
            setEdit({ active: false, text: '', saving: false, error: null, notice: '' });
            if (target.type === 'project') setSel({ type: 'project', slug: target.slug, file: 'MEMORY.md' });
            else setSel({ type: 'global', file: 'MEMORY.md' });
            var deleteRuleFailures = rulesSyncFailureNote(result && result.rulesSynced);
            if (deleteRuleFailures) setFlash('已删除文件' + deleteRuleFailures);
            refreshOverview().catch(function () { /* surfaced via store.error */ });
          }, function (err) {
            setDeleting({ open: true, busy: false, error: errorText(err) });
          });
        };
        var saveEdit = function () {
          if (!sel || !file.data || edit.saving) return;
          var payload = toFilePayload(sel);
          if (!payload) return;
          payload.content = edit.text;
          var saveSeq = ++saveSeqRef.current;
          var targetSelKey = selKeyRef.current;
          setEdit(function (prev) { return Object.assign({}, prev, { saving: true, error: null, notice: '' }); });
          rpcCall('memory.file.save', payload).then(unwrapRpc).then(function (value) {
            if (saveSeq !== saveSeqRef.current) return;
            if (selKeyRef.current !== targetSelKey) {
              // 响应返回前已切换文件：不覆盖当前文件内容，只刷新概览与索引。
              refreshOverview().catch(function () { /* refresh error surfaced via store */ });
              return;
            }
            setFile({ loading: false, error: null, data: value });
            setEdit({ active: false, text: '', saving: false, error: null, notice: '已保存' + rulesSyncFailureNote(value && value.rulesSynced) });
            refreshOverview().catch(function () { /* refresh error surfaced via store */ });
          }, function (err) {
            if (saveSeq !== saveSeqRef.current) return;
            if (selKeyRef.current !== targetSelKey) return;
            setEdit(function (prev) { return Object.assign({}, prev, { saving: false, error: errorText(err) }); });
          });
        };

        var previewContent = null;
        if (!sel) {
          previewContent = h('div', { className: 'dmf-empty dmf-empty-main' },
            h('div', { className: 'dmf-empty-title' }, '暂无可显示的记忆文件'),
            h('div', { className: 'dmf-empty-desc' }, '当前模块下还没有内容。可以在会话中使用记忆工具写入，或到设置中检查目录。')
          );
        } else if (file.loading) {
          previewContent = h('div', { className: 'dmf-empty dmf-empty-main' }, h(Spinner), h('span', null, '正在读取文件…'));
        } else if (file.error) {
          previewContent = h('div', { className: 'dmf-pane-pad' },
            h('div', { className: 'dmf-banner is-error' },
              h('span', null, '读取失败：' + file.error),
              h('button', { type: 'button', className: 'dmf-btn', onClick: function () { setTick(function (v) { return v + 1; }); } }, '重试')
            )
          );
        } else if (file.data) {
          var content = file.data.content || '';
          if (sel.type === 'rules' && sel.file === 'state.json') {
            try { content = JSON.stringify(JSON.parse(content), null, 2); } catch (e) { /* keep raw */ }
          }
          var metaRow = h('div', { className: 'dmf-preview-meta' },
            h('code', { className: 'dmf-preview-path', title: file.data.path }, file.data.path),
            h('span', { className: 'dmf-preview-stats' },
              (formatBytes(file.data.size) ? formatBytes(file.data.size) + ' · ' : '') + (formatTime(file.data.mtimeMs) || '') + (edit.notice ? ' · ' + edit.notice : '')
            )
          );
          if (edit.active) {
            var editDirty = edit.text !== (file.data.content || '');
            previewContent = h('div', { className: 'dmf-preview' },
              metaRow,
              h('textarea', {
                className: 'dmf-editor',
                value: edit.text,
                spellCheck: false,
                'aria-label': '编辑文件内容',
                onChange: function (e) {
                  var value = e && e.target ? e.target.value : '';
                  setEdit(function (prev) { return Object.assign({}, prev, { text: value, error: null, notice: '' }); });
                },
              }),
              h('div', { className: 'dmf-editor-foot' },
                h('span', { className: 'dmf-editor-status' + (edit.error ? ' is-error' : '') },
                  edit.error ? ('保存失败：' + edit.error) : (editDirty ? '已修改，点击保存写入记忆文件' : '未修改')
                ),
                h('button', {
                  type: 'button', className: 'dmf-btn dmf-btn-primary',
                  disabled: edit.saving || !editDirty,
                  onClick: saveEdit,
                }, edit.saving ? '保存中…' : '保存')
              )
            );
          } else {
            previewContent = h('div', { className: 'dmf-preview' },
              metaRow,
              h('pre', { className: 'dmf-file-content' }, content === '' ? '（空文件）' : content)
            );
          }
        } else {
          previewContent = h('div', { className: 'dmf-empty dmf-empty-main' }, h(Spinner));
        }

        var flashBanner = flash ? h('div', { className: 'dmf-pane-pad' }, h('div', { className: 'dmf-banner is-warn' }, h('span', null, flash))) : null;
        var rightPane = h('section', { className: 'dmf-content' },
          h('div', { className: 'dmf-preview-head' },
            h('div', { className: 'dmf-breadcrumb', title: breadcrumb }, breadcrumb),
            h('div', { className: 'dmf-preview-actions' },
              edit.active
                ? h('button', {
                    type: 'button', className: 'dmf-btn dmf-btn-ghost dmf-btn-small',
                    disabled: edit.saving,
                    onClick: cancelEdit,
                  }, '取消')
                : h('button', {
                    type: 'button', className: 'dmf-btn dmf-btn-ghost dmf-btn-small',
                    disabled: !sel,
                    onClick: function () { setTick(function (v) { return v + 1; }); },
                  }, '重新读取'),
              edit.active ? null : h('button', {
                type: 'button', className: 'dmf-btn dmf-btn-ghost dmf-btn-small',
                disabled: !canEdit,
                title: canEdit ? '编辑文件内容' : (file.data && file.data.truncated ? '文件过长，请在磁盘上编辑' : '当前文件不可编辑'),
                onClick: beginEdit,
              }, '编辑'),
              (edit.active || !canDelete) ? null : h('button', {
                type: 'button', className: 'dmf-btn dmf-btn-ghost dmf-btn-small dmf-btn-danger',
                title: '删除这个记忆文件',
                onClick: beginDelete,
              }, '删除')
            )
          ),
          flashBanner,
          previewContent
        );

        var deleteModal = deleting.open
          ? h('div', { className: 'dmf-modal-backdrop', role: 'presentation' },
              h('div', { className: 'dmf-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': '删除记忆文件' },
                h('div', { className: 'dmf-modal-title' }, '确认删除记忆文件？'),
                h('div', { className: 'dmf-modal-desc' },
                  '将删除文件 ', h('code', { className: 'dmf-modal-path' }, (file.data && file.data.path) || (sel && sel.file) || ''),
                  '，并从索引中移除对应条目。此操作不可撤销，删除后不能恢复。'
                ),
                deleting.error ? h('div', { className: 'dmf-banner is-error' }, h('span', null, '删除失败：' + deleting.error)) : null,
                h('div', { className: 'dmf-modal-actions' },
                  h('button', { type: 'button', className: 'dmf-btn', disabled: deleting.busy, onClick: cancelDelete }, '取消'),
                  h('button', { type: 'button', className: 'dmf-btn dmf-btn-danger-solid', disabled: deleting.busy, onClick: confirmDelete }, deleting.busy ? '删除中…' : '确认删除')
                )
              )
            )
          : null;

        var settingsPane = h('div', { className: 'dmf-content dmf-content-settings' },
          h(SettingsForm, { embedded: true })
        );

        return h('div', { className: 'dmf-main', ref: rootRef },
          h('div', { className: 'dmf-main-header' },
            h('div', { className: 'dmf-header-title' },
              h(MemoryIcon, { size: 20, className: 'dmf-header-icon' }),
              h('div', null,
                h('div', { className: 'dmf-title' }, view === 'settings' ? '记忆管理 · 设置' : (view === 'import' ? '记忆管理 · 导入' : '记忆管理')),
                h('div', { className: 'dmf-subtitle' }, view === 'settings'
                  ? '配置记忆目录、注入与自动同步，以及侧边栏入口位置'
                  : (view === 'import' ? '从其他记忆系统导入全局记忆与项目记忆' : '查看全局记忆、项目记忆与工作区规则'))
              )
            ),
            h('div', { className: 'dmf-header-actions' },
              view === 'browse'
                ? [
                    h('button', { key: 'refresh', type: 'button', className: 'dmf-btn', disabled: state.loading, onClick: doRefresh }, state.loading ? '刷新中…' : '刷新'),
                    h('button', { key: 'import', type: 'button', className: 'dmf-btn', onClick: function () { setView('import'); } }, '导入'),
                    h('button', { key: 'settings', type: 'button', className: 'dmf-btn dmf-btn-primary', onClick: function () { setView('settings'); } }, '设置'),
                  ]
                : h('button', { type: 'button', className: 'dmf-btn', onClick: function () { setView('browse'); if (view === 'import') doRefresh(); } }, '返回记忆浏览')
            )
          ),
          state.error ? h('div', { className: 'dmf-banner is-error dmf-banner-inline' }, h('span', null, '刷新失败：' + state.error)) : null,
          view === 'settings'
            ? settingsPane
            : (view === 'import' ? importPane : h('div', { className: 'dmf-body' }, leftColumn, rightPane)),
          deleteModal
        );
      }

      // ───────────────────────── 样式 ─────────────────────────

      var CSS = [
        '.dmf-main{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dsw-alias-bg-base,#17181b);color:var(--dsw-alias-label-primary,#e8e9ed);box-sizing:border-box}',
        '.dmf-main *,.dmf-settings *,.dmf-modal *{box-sizing:border-box}',
        '.dmf-main-header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 20px;border-bottom:1px solid var(--dsw-alias-border-subtle,#2c2f36);flex:none}',
        '.dmf-header-title{display:flex;align-items:center;gap:10px;min-width:0}',
        '.dmf-header-icon{flex:none;opacity:.9}',
        '.dmf-title{font-size:15px;font-weight:600;line-height:22px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '.dmf-subtitle{font-size:12px;line-height:17px;color:var(--dsw-alias-label-secondary,#a9adb8);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '.dmf-header-actions{display:flex;align-items:center;gap:8px;flex:none}',
        '.dmf-body{display:flex;flex:1;min-height:0;min-width:0}',
        '.dmf-sidebar{width:282px;flex:none;border-right:1px solid var(--dsw-alias-border-subtle,#2c2f36);background:var(--dsw-alias-bg-layer-1,#1c1e24);display:flex;min-height:0}',
        '.dmf-side-scroll{flex:1;overflow:auto;padding:10px 8px 20px}',
        '.dmf-group{margin-bottom:10px}',
        '.dmf-group-head{width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px;border:0;background:transparent;color:var(--dsw-alias-label-secondary,#b8bcc4);cursor:pointer;padding:7px 8px;border-radius:8px;font:inherit;font-size:12px;font-weight:600;letter-spacing:.02em;text-align:left}',
        '.dmf-group-head:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14));color:var(--dsw-alias-label-primary,#e8e9ed)}',
        '.dmf-group-head.is-active{color:var(--dsw-alias-label-primary,#e8e9ed)}',
        '.dmf-group-label{display:flex;align-items:center;gap:5px;min-width:0}',
        '.dmf-group-caret{flex:none;display:inline-flex;align-items:center;justify-content:center;width:14px;height:16px;font-size:10px;line-height:1;color:var(--dsw-alias-label-tertiary,#8a8f9c);cursor:pointer;border-radius:4px}',
        '.dmf-group-caret:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.18));color:var(--dsw-alias-label-primary,#e8e9ed)}',
        '.dmf-group-title{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '.dmf-count{flex:none;min-width:22px;text-align:center;font-size:11px;font-weight:500;padding:1px 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,#262930);color:var(--dsw-alias-label-secondary,#a9adb8)}',
        '.dmf-group-body{display:flex;flex-direction:column;gap:1px}',
        '.dmf-side-empty{padding:6px 10px;font-size:12px;color:var(--dsw-alias-label-tertiary,#7d8290)}',
        '.dmf-file-row{display:flex;align-items:center;gap:6px;width:100%;min-width:0;border:0;background:transparent;text-align:left;font:inherit;color:var(--dsw-alias-label-secondary,#b8bcc4);cursor:pointer;padding:5px 8px;border-radius:6px}',
        '.dmf-file-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14));color:var(--dsw-alias-label-primary,#e8e9ed)}',
        '.dmf-file-row.is-active{background:var(--dsw-alias-interactive-bg-active,rgba(128,128,128,.2));color:var(--dsw-alias-label-primary,#f2f3f5)}',
        '.dmf-file-row-main{display:flex;flex-direction:column;min-width:0;gap:1px}',
        '.dmf-file-row-name{font-size:12.5px;line-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '.dmf-file-row-sub{font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary,#7d8290);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '.dmf-tree-item{margin-bottom:2px}',
        '.dmf-project-line{display:flex;align-items:stretch;gap:2px;min-width:0}',
        '.dmf-project-row{display:flex;flex:1 1 auto;align-items:center;gap:4px;width:auto;min-width:0;border:0;background:transparent;text-align:left;font:inherit;color:var(--dsw-alias-label-secondary,#b8bcc4);cursor:pointer;padding:6px 8px;border-radius:6px}',
        '.dmf-project-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14));color:var(--dsw-alias-label-primary,#e8e9ed)}',
        '.dmf-project-row.is-active{background:var(--dsw-alias-interactive-bg-active,rgba(128,128,128,.16));color:var(--dsw-alias-label-primary,#f2f3f5)}',
        '.dmf-project-main{display:flex;flex-direction:column;min-width:0;gap:1px}',
        '.dmf-project-title{font-size:12.5px;line-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:500}',
        '.dmf-project-sub{font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary,#7d8290);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '.dmf-sub-files{display:flex;flex-direction:column;gap:1px;margin:1px 0 4px 12px;padding-left:6px;border-left:1px solid var(--dsw-alias-border-subtle,#2c2f36)}',
        '.dmf-content{flex:1;min-width:0;min-height:0;overflow:auto;padding:14px 18px 24px;display:flex;flex-direction:column;gap:10px}',
        '.dmf-content-settings{padding:16px 20px 28px;align-items:center}',
        '.dmf-content-settings .dmf-settings{width:100%;max-width:820px}',
        '.dmf-preview-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex:none}',
        '.dmf-breadcrumb{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#a9adb8);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}',
        '.dmf-preview-actions{display:flex;align-items:center;gap:4px;flex:none}',
        '.dmf-preview{display:flex;flex-direction:column;gap:8px;min-width:0;min-height:0;flex:1}',
        '.dmf-preview-meta{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-tertiary,#7d8290);line-height:16px}',
        '.dmf-preview-path{font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f9a);word-break:break-all}',
        '.dmf-preview-stats{flex:none}',
        '.dmf-file-content{margin:0;padding:12px 14px;border:1px solid var(--dsw-alias-border-subtle,#2c2f36);border-radius:10px;background:var(--dsw-alias-bg-layer-2,#1e2026);color:var(--dsw-alias-label-primary,#e8e9ed);font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:12px;line-height:1.55;white-space:pre-wrap;word-break:break-word;overflow:auto;tab-size:2;flex:1;min-height:0}',
        '.dmf-editor{flex:1;min-height:200px;width:100%;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2,#3a3d45);border-radius:10px;background:var(--dsw-alias-bg-layer-2,#1e2026);color:var(--dsw-alias-label-primary,#e8e9ed);font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:12px;line-height:1.55;tab-size:2;resize:none;outline:none;box-sizing:border-box;white-space:pre;overflow:auto}',
        '.dmf-editor:focus{border-color:var(--dsw-alias-link,#7aa2ff)}',
        '.dmf-editor-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;flex:none}',
        '.dmf-editor-status{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#7d8290)}',
        '.dmf-editor-status.is-error{color:var(--dsw-alias-state-error-primary,#ff8f8f)}',
        '.dmf-empty{display:flex;align-items:center;justify-content:center;gap:8px;padding:18px;font-size:12.5px;color:var(--dsw-alias-label-secondary,#a9adb8)}',
        '.dmf-empty-main{flex:1;flex-direction:column;text-align:center;gap:6px}',
        '.dmf-empty-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#e8e9ed)}',
        '.dmf-empty-desc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#7d8290);max-width:360px}',
        '.dmf-pane-pad{padding:14px 18px}',
        '.dmf-banner{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border-radius:8px;font-size:12.5px;line-height:18px;border:1px solid transparent;word-break:break-word}',
        '.dmf-banner.is-error{background:var(--dsw-alias-state-error-bg,rgba(224,84,84,.12));border-color:var(--dsw-alias-state-error-border,rgba(224,84,84,.35));color:var(--dsw-alias-state-error-primary,#ff8f8f)}',
        '.dmf-banner.is-warn{background:var(--dsw-alias-state-warn-bg,rgba(220,160,40,.12));border-color:var(--dsw-alias-state-warn-border,rgba(220,160,40,.35));color:var(--dsw-alias-state-warn-label,#f0c36a)}',
        '.dmf-banner.is-ok{background:var(--dsw-alias-state-success-bg,rgba(70,180,120,.12));border-color:var(--dsw-alias-state-success-border,rgba(70,180,120,.3));color:var(--dsw-alias-state-success-primary,#6fd39a)}',
        '.dmf-banner-inline{margin:10px 18px 0;flex:none}',
        '.dmf-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;height:30px;padding:0 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#3a3d45);background:var(--dsw-alias-bg-layer-2,#22252c);color:var(--dsw-alias-label-primary,#e8e9ed);font:inherit;font-size:12.5px;line-height:1;cursor:pointer;white-space:nowrap}',
        '.dmf-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.16))}',
        '.dmf-btn:disabled{opacity:.5;cursor:default}',
        '.dmf-btn-primary{border-color:transparent;background:var(--dsw-alias-label-primary,#e8e9ed);color:var(--dsw-alias-bg-base,#17181b);font-weight:600}',
        '.dmf-btn-primary:hover:not(:disabled){background:var(--dsw-alias-label-primary,#f2f3f5)}',
        '.dmf-btn-ghost{background:transparent;border-color:transparent;color:var(--dsw-alias-label-secondary,#b8bcc4)}',
        '.dmf-btn-ghost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14));color:var(--dsw-alias-label-primary,#e8e9ed)}',
        '.dmf-btn-danger{color:var(--dsw-alias-state-error-primary,#ff8f8f)}',
        '.dmf-btn-danger:hover:not(:disabled){background:var(--dsw-alias-state-error-bg,rgba(224,84,84,.12));color:var(--dsw-alias-state-error-primary,#ff8f8f)}',
        '.dmf-btn-danger-solid{border-color:transparent;background:var(--dsw-alias-state-error-primary,#e05454);color:#fff;font-weight:600}',
        '.dmf-btn-danger-solid:hover:not(:disabled){filter:brightness(1.08)}',
        '.dmf-btn-small{height:26px;padding:0 8px;font-size:12px}',
        '.dmf-spinner{display:inline-block;width:14px;height:14px;border:2px solid var(--dsw-alias-border-l2,#3a3d45);border-top-color:var(--dsw-alias-label-secondary,#b8bcc4);border-radius:50%;animation:dmf-spin .8s linear infinite;flex:none}',
        '@keyframes dmf-spin{to{transform:rotate(360deg)}}',
        '.dmf-side-icon{display:block}',
        '.dmf-footer-btn{appearance:none;display:flex;align-items:center;gap:var(--dsh-sidebar-label-gap,6px);height:32px;min-height:32px;min-width:0;margin:2px var(--dsh-sidebar-inline-padding,8px);padding:5px calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px));border:0;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-primary,#e8e9ed);font:inherit;line-height:22px;text-align:left;cursor:pointer;flex:1 1 auto}',
        '.dmf-footer-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14));color:var(--dsw-alias-label-primary,#e8e9ed)}',
        '.dmf-footer-btn:not(.is-wide){flex:none;width:36px;height:36px;min-height:36px;padding:0;margin:0 auto;gap:0;justify-content:center}',
        '.dmf-footer-label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '.dmf-settings{display:flex;flex-direction:column;gap:14px;width:100%;font-size:13px;color:var(--dsw-alias-label-primary,#e8e9ed)}',
        '.dmf-settings-page{width:100%;max-width:none;height:auto;min-height:0;display:flex;justify-content:flex-start}',
        '.dmf-settings-head{display:flex;align-items:center;gap:10px;padding:2px 2px 4px}',
        '.dmf-settings-title{font-size:14px;font-weight:600;line-height:20px}',
        '.dmf-settings-desc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#a9adb8)}',
        '.dmf-card{display:flex;flex-direction:column;gap:12px;padding:14px 16px;border:1px solid var(--dsw-alias-border-subtle,#2c2f36);border-radius:12px;background:var(--dsw-alias-bg-layer-1,#1c1e24)}',
        '.dmf-card-title{font-size:13px;font-weight:600;line-height:19px}',
        '.dmf-card-desc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#a9adb8);margin-top:-4px}',
        '.dmf-field{display:flex;flex-direction:column;gap:5px;min-width:0}',
        '.dmf-label{font-size:12.5px;font-weight:500;line-height:18px;color:var(--dsw-alias-label-primary,#e8e9ed)}',
        '.dmf-input{width:100%;height:32px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2,#3a3d45);border-radius:8px;background:var(--dsw-alias-bg-layer-2,#22252c);color:var(--dsw-alias-label-primary,#e8e9ed);font:inherit;font-size:12.5px;outline:none}',
        '.dmf-input:focus{border-color:var(--dsw-alias-link,#7aa2ff)}',
        '.dmf-input.is-mono{font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:12px}',
        '.dmf-input.is-number{width:180px;max-width:100%}',
        '.dmf-field-help{font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-tertiary,#7d8290);word-break:break-word}',
        '.dmf-field-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px}',
        '.dmf-check{display:flex;align-items:flex-start;gap:9px;cursor:pointer}',
        '.dmf-check input[type="checkbox"]{flex:none;width:15px;height:15px;margin:1px 0 0;accent-color:var(--dsw-alias-link,#7aa2ff);cursor:pointer}',
        '.dmf-check-body{display:flex;flex-direction:column;gap:2px;min-width:0}',
        '.dmf-check-title{font-size:12.5px;line-height:18px;font-weight:500}',
        '.dmf-seg{display:inline-flex;align-self:flex-start;border:1px solid var(--dsw-alias-border-l2,#3a3d45);border-radius:999px;overflow:hidden;background:var(--dsw-alias-bg-layer-2,#22252c)}',
        '.dmf-seg-btn{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary,#b8bcc4);font:inherit;font-size:12px;line-height:1;padding:7px 12px;cursor:pointer;white-space:nowrap}',
        '.dmf-seg-btn:hover:not(.is-on){background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14))}',
        '.dmf-seg-btn.is-on{background:var(--dsw-alias-label-primary,#e8e9ed);color:var(--dsw-alias-bg-base,#17181b);font-weight:600}',
        '.dmf-settings-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:2px 0 8px}',
        '.dmf-dirty-hint{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#7d8290)}',
        '.dmf-modal-backdrop{position:fixed;inset:0;z-index:1200;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.36));backdrop-filter:blur(2px)}',
        '.dmf-modal{width:min(600px,100%);max-height:calc(100vh - 32px);overflow:auto;padding:16px;border:1px solid var(--dsw-alias-border-l2,#3a3d45);border-radius:12px;background:var(--dsw-alias-bg-layer-3,#20232a);color:var(--dsw-alias-label-primary,#e8e9ed);box-shadow:0 12px 40px rgba(0,0,0,.35);display:flex;flex-direction:column;gap:10px}',
        '.dmf-modal-title{font-size:14px;font-weight:600;line-height:20px}',
        '.dmf-modal-desc{font-size:12.5px;line-height:19px;color:var(--dsw-alias-label-secondary,#b8bcc4)}',
        '.dmf-modal-path{font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:11.5px;word-break:break-all;color:var(--dsw-alias-label-primary,#e8e9ed)}',
        '.dmf-migrate-list{display:flex;flex-direction:column;gap:8px;max-height:280px;overflow:auto}',
        '.dmf-migrate-item{padding:9px 10px;border:1px solid var(--dsw-alias-border-subtle,#2c2f36);border-radius:8px;background:var(--dsw-alias-bg-layer-2,#22252c);display:flex;flex-direction:column;gap:4px}',
        '.dmf-migrate-label{display:flex;align-items:center;justify-content:space-between;gap:8px}',
        '.dmf-migrate-name{font-size:12.5px;font-weight:600}',
        '.dmf-migrate-count{font-size:11.5px;color:var(--dsw-alias-label-secondary,#a9adb8);flex:none}',
        '.dmf-migrate-path{font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-secondary,#a9adb8);word-break:break-all}',
        '.dmf-migrate-from{color:var(--dsw-alias-label-tertiary,#7d8290)}',
        '.dmf-migrate-to{color:var(--dsw-alias-label-tertiary,#7d8290)}',
        '.dmf-migrate-path code{font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:11px;color:var(--dsw-alias-label-primary,#e8e9ed)}',
        '.dmf-migrate-conflict{font-size:11.5px;line-height:17px;color:var(--dsw-alias-state-error-primary,#ff8f8f);word-break:break-word}',
        '.dmf-modal-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;padding-top:2px}',
        '.dmf-import-sources{display:flex;flex-direction:column;gap:4px;max-height:220px;overflow:auto}',
        '.dmf-import-source{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;min-width:0;padding:8px 10px;border:1px solid var(--dsw-alias-border-subtle,#2c2f36);border-radius:8px;background:var(--dsw-alias-bg-layer-2,#22252c);color:var(--dsw-alias-label-primary,#e8e9ed);font:inherit;text-align:left;cursor:pointer}',
        '.dmf-import-source:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14))}',
        '.dmf-import-source.is-active{border-color:var(--dsw-alias-link,#7aa2ff)}',
        '.dmf-import-source-main{display:flex;flex-direction:column;gap:2px;min-width:0}',
        '.dmf-import-source-label{font-size:12.5px;line-height:18px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '.dmf-import-source-path{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#7d8290);font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '.dmf-import-dir-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
        '.dmf-import-dir-row .dmf-input{flex:1;min-width:240px}',
        '.dmf-import-summary{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#a9adb8)}',
        '.dmf-import-tag{padding:1px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,#3a3d45);font-size:11px}',
        '.dmf-import-files{display:flex;flex-direction:column;gap:4px;max-height:320px;overflow:auto}',
        '.dmf-import-file{display:flex;align-items:flex-start;gap:9px;padding:7px 9px;border:1px solid var(--dsw-alias-border-subtle,#2c2f36);border-radius:8px;background:var(--dsw-alias-bg-layer-2,#22252c);cursor:pointer}',
        '.dmf-import-file input[type="checkbox"]{flex:none;width:15px;height:15px;margin:2px 0 0;accent-color:var(--dsw-alias-link,#7aa2ff);cursor:pointer}',
        '.dmf-import-file-main{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}',
        '.dmf-import-file-title{font-size:12.5px;line-height:18px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '.dmf-import-file-sub{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#7d8290);word-break:break-all}',
        '.dmf-import-file-desc{font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-secondary,#a9adb8);word-break:break-word}',
        '.dmf-import-new{display:flex;flex-direction:column;gap:10px;padding:10px;border:1px dashed var(--dsw-alias-border-l2,#3a3d45);border-radius:8px}',
        '.dmf-import-result{display:flex;flex-direction:column;gap:6px}',
        '.dmf-import-result-meta{font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-tertiary,#7d8290);word-break:break-all}',
        '.dmf-import-result-row{display:flex;align-items:flex-start;gap:8px;padding:5px 8px;border-radius:6px;background:var(--dsw-alias-bg-layer-2,#22252c)}',
        '.dmf-import-result-badge{flex:none;font-size:11px;line-height:16px;padding:1px 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,#3a3d45);color:var(--dsw-alias-label-secondary,#b8bcc4)}',
        '.dmf-import-result-badge.is-created,.dmf-import-result-badge.is-updated{color:var(--dsw-alias-state-success-primary,#6fd39a);border-color:var(--dsw-alias-state-success-border,rgba(70,180,120,.3))}',
        '.dmf-import-result-badge.is-skipped{color:var(--dsw-alias-state-warn-label,#f0c36a);border-color:var(--dsw-alias-state-warn-border,rgba(220,160,40,.35))}',
        '.dmf-import-result-badge.is-failed{color:var(--dsw-alias-state-error-primary,#ff8f8f);border-color:var(--dsw-alias-state-error-border,rgba(224,84,84,.35))}',
        '.dmf-path-row{display:flex;align-items:center;gap:8px}',
        '.dmf-path-row .dmf-input{flex:1;min-width:0}',
        '.dmf-path-pick{flex:none;white-space:nowrap}',
        'select.dmf-input{height:32px}',
        '@media (max-width: 720px){.dmf-sidebar{width:220px}.dmf-body{flex-direction:column}.dmf-sidebar{width:100%;max-height:38%;border-right:0;border-bottom:1px solid var(--dsw-alias-border-subtle,#2c2f36)}}',
      ].join('\n');

      function injectCss() {
        if (cssInjected) return;
        cssInjected = true;
        try {
          if (document.getElementById('dsh-memory-files-style')) return;
          var style = document.createElement('style');
          style.id = 'dsh-memory-files-style';
          style.textContent = CSS;
          document.head.appendChild(style);
        } catch (error) { /* ignore */ }
      }

      // ───────────────────────── 插件入口 ─────────────────────────

      function apply(ctx) {
        appCtx = ctx;
        injectCss();
        setSidebarPlacement('top');

        // 主面板（不随侧边栏位置变化；始终可被 selectPanel 打开）
        try {
          if (ctx.slots && typeof ctx.slots.inject === 'function') {
            ctx.slots.inject('main', function () {
              return ctx.slots.register({ name: 'main', key: PANEL_ID }, MemoryMainPanel);
            });
          }
        } catch (error) {
          try { console.error('[dsh-memory-files] main panel registration failed', error); } catch (e) { /* ignore */ }
        }

        // 系统设置中的“记忆管理”一节
        try {
          if (ctx.slots && typeof ctx.slots.inject === 'function') {
            ctx.slots.inject('settings.section', function () {
              var disposers = [];
              try {
                disposers.push(ctx.slots.register({
                  name: 'settings.section',
                  id: SETTINGS_SECTION_ID,
                  order: 36,
                  label: function () { return '记忆管理'; },
                }, SettingsSection));
              } catch (error) {
                try { console.error('[dsh-memory-files] settings section registration failed', error); } catch (e) { /* ignore */ }
              }
              try {
                var iconDispose = ctx.slots.inject('settings.section.icon', function () {
                  return ctx.slots.register({
                    name: 'settings.section.icon',
                    id: SETTINGS_SECTION_ID,
                  }, function (iconProps) {
                    return h(MemoryIcon, { size: (iconProps && typeof iconProps.size === 'number') ? iconProps.size : 16 });
                  });
                });
                if (typeof iconDispose === 'function') disposers.push(iconDispose);
              } catch (error) { /* icon optional */ }
              return function () {
                for (var i = disposers.length - 1; i >= 0; i--) {
                  try { disposers[i](); } catch (error) { /* ignore */ }
                }
              };
            });
          }
        } catch (error) {
          try { console.error('[dsh-memory-files] settings registration failed', error); } catch (e) { /* ignore */ }
        }

        ensureOverviewLoaded();
        try {
          if (typeof ctx.on === 'function') {
            ctx.on('connection/reset', function () {
              refreshOverview().catch(function () { /* surfaced via store.error */ });
            });
          }
        } catch (error) { /* optional event */ }
      }

      exports.name = 'dsh-memory-files';
      exports.inject = ['slots', 'connection'];
      exports.apply = apply;
      module.exports = exports;
      return module.exports;
    },
  });
})(window);
