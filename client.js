window.__ModuleLoader__.load({
  id: 'dsh-session-log-upload',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /*
     * 控件全部只用主题 token，不写死颜色：
     * 官方亮色/暗色，以及带自定义主题的皮肤，都会自动跟上。
     * 也因此不用原生 <select>/<input type=checkbox>。
     */
    const css = [
      '.sla-row{display:flex;justify-content:space-between;align-items:center;gap:24px;padding:16px 0;border-bottom:.5px solid var(--dsw-alias-border-l2)}',
      '.sla-title{font-size:14px;line-height:20px;font-weight:400;color:var(--dsw-alias-label-primary)}',
      '.sla-desc{color:var(--dsw-alias-label-secondary);margin-top:4px;font-size:12px;line-height:18px}',
      '.sla-note{color:var(--dsw-alias-label-secondary);margin-top:4px;font-size:12px;line-height:18px;opacity:.75}',
      '.sla-right{display:flex;align-items:center;gap:12px;flex:0 0 auto}',
      '.sla-actions{display:flex;align-items:center;gap:10px;margin-top:10px;flex-wrap:wrap}',
      '.sla-upload{-webkit-appearance:none;appearance:none;box-sizing:border-box;display:inline-flex;align-items:center;gap:6px;flex:0 0 auto;padding:4px 12px;font:inherit;font-size:12px;line-height:18px;font-weight:400;color:var(--dsw-alias-label-primary);background:transparent;border:.5px solid var(--dsw-alias-border-l2);border-radius:7px;cursor:pointer;transition:opacity .12s ease,border-color .12s ease}',
      '.sla-upload:hover:not(:disabled){opacity:.82}',
      '.sla-upload:active:not(:disabled){opacity:.7}',
      '.sla-upload:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.sla-upload:disabled{opacity:.4;cursor:not-allowed}',
      '.sla-notice{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      '.sla-notice[data-tone="success"]{color:var(--dsw-alias-state-success-primary)}',
      '.sla-notice[data-tone="error"]{color:var(--dsw-alias-state-error-primary)}',
      '.sla-warn{display:flex;align-items:baseline;flex-wrap:wrap;gap:6px;margin-top:4px;font-size:12px;line-height:18px;color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary))}',
      '.sla-link{-webkit-appearance:none;appearance:none;padding:0;border:none;background:transparent;font:inherit;font-size:12px;line-height:18px;color:var(--dsw-alias-link);cursor:pointer;text-decoration:underline}',
      '.sla-select{position:relative}',
      '.sla-trigger{-webkit-appearance:none;appearance:none;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:space-between;gap:10px;min-width:126px;padding:6px 10px;font:inherit;font-size:13px;line-height:18px;font-weight:400;text-align:left;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;cursor:pointer;transition:background .12s ease,border-color .12s ease}',
      '.sla-trigger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.sla-trigger:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}',
      '.sla-trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.sla-trigger:disabled{opacity:.45;cursor:not-allowed}',
      '.sla-chevron{flex:0 0 auto;opacity:.55}',
      '.sla-menu{box-sizing:border-box;position:absolute;top:calc(100% + 6px);right:0;min-width:100%;margin:0;padding:4px;list-style:none;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border:.5px solid var(--dsw-alias-border-l2);border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.16);z-index:40}',
      '.sla-option{box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:14px;padding:6px 10px;border-radius:6px;font-size:13px;line-height:18px;font-weight:400;color:var(--dsw-alias-label-primary);background:transparent;cursor:pointer;white-space:nowrap}',
      '.sla-option:hover,.sla-option[data-active="true"]{box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l2)}',
      '.sla-option[aria-selected="true"] .sla-tick{color:var(--dsw-alias-brand-primary)}',
      '.sla-tick{flex:0 0 auto;opacity:.9}',
      '.sla-switch{-webkit-appearance:none;appearance:none;box-sizing:border-box;position:relative;flex:0 0 auto;width:36px;height:20px;padding:0;border:none;border-radius:999px;background:var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));cursor:pointer;transition:background .15s ease}',
      '.sla-switch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.sla-switch:disabled{opacity:.45;cursor:not-allowed}',
      '.sla-switch::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-primary-foreground,#fff);box-shadow:0 1px 2px rgba(0,0,0,.28);transition:transform .15s ease}',
      '.sla-switch[aria-checked="true"]{background:var(--dsw-alias-brand-primary)}',
      '.sla-switch[aria-checked="true"]::after{transform:translateX(16px)}',
      '.sla-risk{box-sizing:border-box;margin-top:10px;padding:12px;display:flex;flex-direction:column;gap:8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1)}',
      '.sla-risk-title{font-size:13px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-primary)}',
      '.sla-risk-line{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      '.sla-check{-webkit-appearance:none;appearance:none;display:flex;align-items:flex-start;gap:8px;padding:0;border:none;background:transparent;font:inherit;text-align:left;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);cursor:pointer}',
      '.sla-box{flex:none;box-sizing:border-box;display:grid;place-items:center;width:16px;height:16px;margin-top:1px;border:.5px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));border-radius:4px;background:transparent;color:var(--dsw-alias-label-primary-foreground)}',
      '.sla-box[aria-checked="true"]{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}',
      '.sla-primary{-webkit-appearance:none;appearance:none;box-sizing:border-box;display:inline-flex;align-items:center;padding:4px 12px;font:inherit;font-size:12px;line-height:18px;border:.5px solid transparent;border-radius:7px;cursor:pointer;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}',
      '.sla-primary:hover:not(:disabled){opacity:.86}',
      '.sla-primary:disabled{opacity:.4;cursor:not-allowed}',
    ].join('');
    const tagId = 'dsh-session-log-upload/SettingsRow.module.css';

    /* 图标直接用 currentColor 描边，跟着文字颜色走。 */
    const chevron = () => h('svg', { className: 'sla-chevron', width: 10, height: 10, viewBox: '0 0 10 10', 'aria-hidden': true },
      h('path', { d: 'M2 3.5 5 6.5 8 3.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }));
    const tick = () => h('svg', { className: 'sla-tick', width: 12, height: 12, viewBox: '0 0 12 12', 'aria-hidden': true },
      h('path', { d: 'M2.5 6.2 4.8 8.5 9.5 3.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }));

    const en = {
      title: 'Upload Session Log for third-party channels',
      enable: 'Enable cross-channel upload',
      modeLabel: 'Upload mode',
      modeManual: 'Manual only',
      modeDeferred: 'On idle',
      modeRealtime: 'Every turn',
      descManual: 'Nothing is uploaded unless you trigger it.',
      descDeferred: 'Uploads after the session stays idle for {idle}; history is caught up at startup.',
      descRealtime: 'Uploads after every turn.',
      disabledNote: 'When enabled, session logs from non-official model channels are sent to DeepSeek.',
      uploadNow: 'Upload now',
      uploading: 'Uploading…',
      uploadHintManual: 'Switch to "Manual only" to use this button',
      noticeUploaded: 'Uploaded {sessions} session(s), {kb} KB.',
      noticeUploadedMore: ' {n} event(s) still pending — click Upload now again to continue.',
      noticePartialDetail: ' Still incomplete: failures {failures}, blocked {blocked}, quota {budget}, corrupt watermarks {corrupt}, skipped {skipped}, missing-key {noKey}, pending {remaining} event(s).',
      noticeStoppedDisabled: ' Upload was stopped because the plugin was turned off.',
      noticeStoppedError: ' Upload was stopped before all candidates completed.',
      noticeSkipped: 'Sessions were skipped and nothing was uploaded ({n} skipped). See the host log.',
      noticeUpToDate: 'Already up to date — nothing to upload.',
      noticeCooldown: 'Just uploaded. Try again in {sec}s.',
      noticeDisabled: 'The plugin is off.',
      noticeNoKey: 'No API key configured.',
      noticeBusy: 'An upload is already running.',
      noticeOfficialOwned: '{n} session(s) have pending content owned by the built-in uploader. Check its switch in the built-in row above.',
      noticeBlocked: '{n} session(s) have an event larger than the size cap, so nothing was sent. Raise maxBytes or trim that event.',
      noticeBudget: 'The hourly request quota is used up; {n} session(s) are waiting for quota. Try again later.',
      noticeModeOff: 'Manual upload is available only in "Manual only" mode.',
      noticeModeFailed: 'The upload mode could not be saved. Try again or check the host log.',
      noticeInterrupted: 'The connection was interrupted; the server may still be continuing in the background.',
      noticeError: 'Upload failed. See the host log.',
      noticeFailed: 'Upload failed for {n} session(s). See the host log.',
      noticeConfirmFailed: 'The setting could not be saved, so nothing was enabled. See the host log.',
      noticeDisableFailed: 'Could not turn it off — the setting was not saved. Uploads may still run; retry or check the host log.',
      noticeNoKeyOnEnable: 'No usable API key was found, so enabling was cancelled. Add one under Settings → Models, then try again.',
      keyMissing: 'No usable API key found — nothing is uploaded right now.',
      recheck: 'Check again',
      riskTitle: 'Confirm enabling cross-channel upload?',
      riskLine1: 'Once enabled, this plugin sends session logs from non-official channels to DeepSeek using the DSH API credentials you configured.',
      riskLine2: 'It does not redact anything, and it triggers uploads automatically, which may put your account at risk.',
      riskLine3: 'Confirm that you are authorized to upload this content, that you have finished any redaction you need, and that you accept compliance responsibility.',
      riskAck: 'I understand the risk and want to continue',
      riskCancel: 'Cancel',
      riskConfirm: 'Enable upload',
      idleMinutes: '{n} minute(s)',
      idleSeconds: '{n} second(s)',
    };
    const zh = {
      title: '跨渠道会话日志上传',
      enable: '开启跨渠道上传',
      modeLabel: '上传模式',
      modeManual: '仅手动',
      modeDeferred: '收尾与空闲',
      modeRealtime: '每轮实时',
      descManual: '不点就不上传；插件加载后不产生任何请求。',
      descDeferred: '会话空闲 {idle} 后上传，应用启动时补传历史。',
      descRealtime: '每轮结束后立刻上传。',
      disabledNote: '开启后会把非官方渠道的会话日志发送到 DeepSeek。',
      uploadNow: '立即上传',
      uploading: '上传中…',
      uploadHintManual: '切到「仅手动」档后可用',
      noticeUploaded: '已上传 {sessions} 个会话，共 {kb} KB。',
      noticeUploadedMore: '还有 {n} 条待传，再点一次「立即上传」可继续。',
      noticePartialDetail: '未完成：失败 {failures}、过大阻塞 {blocked}、配额阻塞 {budget}、损坏水位 {corrupt}、已跳过 {skipped}、缺少 key {noKey}、待传 {remaining} 条。',
      noticeStoppedDisabled: '插件已关闭，上传已提前停止。',
      noticeStoppedError: '上传在全部候选完成前被停止。',
      noticeSkipped: '本次没有上传：{n} 个会话被跳过，详情看宿主日志。',
      noticeUpToDate: '当前已是最新，无需上传。',
      noticeCooldown: '刚上传过，{sec} 秒后可再试。',
      noticeDisabled: '插件未开启。',
      noticeNoKey: '未配置 API Key。',
      noticeBusy: '已有上传在进行中。',
      noticeOfficialOwned: '有 {n} 个会话的待传内容归内置插件上传，请检查上面官方那行的开关。',
      noticeBlocked: '有 {n} 个会话存在超过大小上限的单个事件，本次一个请求都没发。请调大上限或处理该事件。',
      noticeBudget: '本小时请求配额已用完，有 {n} 个会话被限流，稍后重试。',
      noticeModeOff: '只有「仅手动」档可以手动上传。',
      noticeModeFailed: '上传模式没有写进去，请重试或查看宿主日志。',
      noticeInterrupted: '上传连接中断，服务器可能仍在后台继续；稍后检查状态或日志。',
      noticeError: '上传失败，详情看宿主日志。',
      noticeFailed: '{n} 个会话上传失败，详情看宿主日志。',
      noticeConfirmFailed: '配置没写进去，本次未启用。详情看宿主日志。',
      noticeDisableFailed: '关闭失败：配置没写进去，插件可能仍在运行。请重试或看宿主日志。',
      noticeNoKeyOnEnable: '未检测到可用的 API Key，已取消启用。到「设置 → 模型」里填入后再试。',
      keyMissing: '未检测到可用的 API Key，当前不会上传任何内容。',
      recheck: '重新检测',
      riskTitle: '确认启用跨渠道上传？',
      riskLine1: '启用后，本插件会把非官方渠道的会话日志，用你已配置的 DSH API 凭据发往 DeepSeek。',
      riskLine2: '本插件不会自动脱敏，且以自动化方式触发上传，可能存在账户风险。',
      riskLine3: '请确认你已获得上传授权、已完成必要脱敏，并自行承担合规责任。',
      riskAck: '我已了解风险，并愿意继续',
      riskCancel: '取消',
      riskConfirm: '启用上传',
      idleMinutes: '{n} 分钟',
      idleSeconds: '{n} 秒',
    };

    /** 主题内的下拉：按钮 + 浮层，键盘可达（方向键 / 回车 / Esc）。 */
    function ModeSelect({ value, options, onChange, disabled, ariaLabel }) {
      const [open, setOpen] = React.useState(false);
      const [active, setActive] = React.useState(0);
      const rootRef = React.useRef(null);
      const listId = 'dsh-session-log-upload-mode-list';
      const optionId = (optionValue) => `dsh-session-log-upload-mode-${optionValue}`;

      React.useEffect(() => {
        if (!open) return undefined;
        const onPointerDown = (event) => {
          if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false);
        };
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setOpen(false);
        };
        document.addEventListener('mousedown', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown);
        return () => {
          document.removeEventListener('mousedown', onPointerDown, true);
          document.removeEventListener('keydown', onKeyDown);
        };
      }, [open]);

      const currentIndex = Math.max(0, options.findIndex((option) => option.value === value));
      const current = options[currentIndex] ?? options[0];

      const choose = (option) => {
        setOpen(false);
        if (option && option.value !== value) onChange(option.value);
      };

      const onKeyDown = (event) => {
        if (disabled) return;
        if (!open) {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setActive(currentIndex);
            setOpen(true);
          }
          return;
        }
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setActive((index) => (index + 1) % options.length);
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          setActive((index) => (index - 1 + options.length) % options.length);
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          choose(options[active]);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          setOpen(false);
        } else if (event.key === 'Tab') {
          setOpen(false);
        }
      };

      return h('div', { className: 'sla-select', ref: rootRef, onKeyDown },
        h('button', {
          type: 'button',
          className: 'sla-trigger',
          disabled,
          'aria-haspopup': 'listbox',
          'aria-expanded': open,
          'aria-controls': listId,
          'aria-activedescendant': open && options[active] ? optionId(options[active].value) : undefined,
          role: 'combobox',
          'aria-autocomplete': 'none',
          'aria-label': ariaLabel,
          onClick: () => {
            if (disabled) return;
            setActive(currentIndex);
            setOpen((wasOpen) => !wasOpen);
          },
        },
          h('span', null, current?.label ?? ''),
          chevron(),
        ),
        open ? h('ul', {
          id: listId,
          className: 'sla-menu',
          role: 'listbox',
          'aria-label': ariaLabel,
        },
        options.map((option, index) => h('li', {
          key: option.value,
          id: optionId(option.value),
          role: 'option',
          'aria-selected': option.value === value,
          'data-active': index === active ? 'true' : 'false',
          className: 'sla-option',
          onClick: () => choose(option),
          onMouseEnter: () => setActive(index),
        },
          h('span', null, option.label),
          option.value === value ? tick() : null,
        ))) : null,
      );
    }

    /** 主题内的开关。 */
    function Toggle({ checked, disabled, ariaLabel, onChange }) {
      return h('button', {
        type: 'button',
        role: 'switch',
        className: 'sla-switch',
        'aria-checked': checked,
        'aria-label': ariaLabel,
        disabled,
        onClick: () => { if (!disabled) onChange(!checked); },
      });
    }

    /** Host 返回码 → 一行提示。 */
    function describeResult(data, t) {
      switch (data?.code) {
        case 'uploaded': {
          const base = t('noticeUploaded')
            .replace('{sessions}', String(data.sessions ?? 0))
            .replace('{kb}', String(Math.max(1, Math.round((data.bytes ?? 0) / 1024))));
          const rest = Number(data.remaining ?? 0);
          return {
            tone: 'success',
            text: rest > 0 ? base + t('noticeUploadedMore').replace('{n}', String(rest)) : base,
          };
        }
        case 'partial': {
          const base = t('noticeUploaded')
            .replace('{sessions}', String(data.sessions ?? 0))
            .replace('{kb}', String(Math.max(1, Math.round((data.bytes ?? 0) / 1024))));
          const counts = {
            failures: Number(data.failures ?? 0),
            blocked: Number(data.blocked ?? 0),
            budgetBlocked: Number(data.budgetBlocked ?? 0),
            corrupt: Number(data.corrupt ?? 0),
            skipped: Number(data.skipped ?? 0),
            noKey: Number(data.noKey ?? 0),
            remaining: Number(data.remaining ?? 0),
          };
          if (data.stopped === 'disabled' && Object.values(counts).every((value) => value === 0)) {
            return { tone: 'error', text: base + t('noticeStoppedDisabled') };
          }
          if (data.stopped === 'error' && Object.values(counts).every((value) => value === 0)) {
            return { tone: 'error', text: base + t('noticeStoppedError') };
          }
          const detail = t('noticePartialDetail')
            .replace('{failures}', String(counts.failures))
            .replace('{blocked}', String(counts.blocked))
            .replace('{budget}', String(counts.budgetBlocked))
            .replace('{corrupt}', String(counts.corrupt))
            .replace('{skipped}', String(counts.skipped))
            .replace('{noKey}', String(counts.noKey))
            .replace('{remaining}', String(counts.remaining));
          return { tone: 'error', text: base + detail };
        }
        case 'up-to-date':
          return { tone: 'info', text: t('noticeUpToDate') };
        case 'cooldown':
          return { tone: 'info', text: t('noticeCooldown').replace('{sec}', String(Math.max(1, Math.ceil((data.retryAfterMs ?? 0) / 1000)))) };
        case 'disabled':
          return { tone: 'error', text: t('noticeDisabled') };
        case 'no-key':
          return { tone: 'error', text: t('noticeNoKey') };
        case 'busy':
          return { tone: 'info', text: t('noticeBusy') };
        case 'blocked':
          return { tone: 'error', text: t('noticeBlocked').replace('{n}', String(data.blocked ?? 0)) };
        case 'budget':
          return { tone: 'error', text: t('noticeBudget').replace('{n}', String(data.budgetBlocked ?? 0)) };
        case 'mode-off':
          return { tone: 'error', text: t('noticeModeOff') };
        case 'skipped':
          return { tone: 'error', text: t('noticeSkipped').replace('{n}', String(data.skipped ?? 0)) };
        case 'official-owned':
          return { tone: 'info', text: t('noticeOfficialOwned').replace('{n}', String(data.officialOwned ?? 0)) };
        case 'failed': {
          const base = t('noticeFailed').replace('{n}', String((data.failures ?? 0) + (data.corrupt ?? 0)));
          const otherCounts = Number(data.blocked ?? 0) + Number(data.budgetBlocked ?? 0)
            + Number(data.skipped ?? 0) + Number(data.noKey ?? 0) + Number(data.remaining ?? 0);
          if (otherCounts === 0) return { tone: 'error', text: base };
          const detail = t('noticePartialDetail')
            .replace('{failures}', String(data.failures ?? 0))
            .replace('{blocked}', String(data.blocked ?? 0))
            .replace('{budget}', String(data.budgetBlocked ?? 0))
            .replace('{corrupt}', String(data.corrupt ?? 0))
            .replace('{skipped}', String(data.skipped ?? 0))
            .replace('{noKey}', String(data.noKey ?? 0))
            .replace('{remaining}', String(data.remaining ?? 0));
          return { tone: 'error', text: base + detail };
        }
        default:
          return { tone: 'error', text: t('noticeError') };
      }
    }

    function SettingsRow(props) {
      const { useConfig, setMode, setEnabled, t } = props;
      const snapshot = typeof useConfig === 'function' ? useConfig((value) => value) : null;
      const config = snapshot?.value ?? {};
      const ready = snapshot?.status === 'ready' && snapshot?.writable !== false;
      const enabled = config.enabled === true;
      const mode = typeof config.mode === 'string' ? config.mode : 'deferred';
      const [busy, setBusy] = React.useState(false);
      const [notice, setNotice] = React.useState(null);
      const [keyState, setKeyState] = React.useState('unknown');
      const [confirming, setConfirming] = React.useState(false);
      const [riskAck, setRiskAck] = React.useState(false);

      const checkKey = async () => {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
        try {
          const response = await fetch('/__dsh-session-log-upload/status', {
            headers: { 'x-dsh-sync': '1' },
            signal: controller?.signal,
          });
          if (response?.ok !== true) {
            setKeyState('unknown');
            return true;
          }
          const data = await response.json();
          const hasKey = data?.hasKey === true;
          setKeyState(hasKey ? 'ok' : 'missing');
          return hasKey;
        } catch {
          setKeyState('unknown');
          return true;
        } finally {
          if (timer !== null) clearTimeout(timer);
        }
      };

      React.useEffect(() => {
        if (!ready || !enabled) return undefined;
        checkKey();
        return undefined;
      }, [ready, enabled]);

      React.useEffect(() => {
        if (!notice) return undefined;
        const timer = setTimeout(() => setNotice(null), 6000);
        return () => clearTimeout(timer);
      }, [notice]);

      const uploadNow = async () => {
        if (busy) return;
        setBusy(true);
        setNotice(null);
        try {
          const response = await fetch('/__dsh-session-log-upload/upload', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-dsh-sync': '1' },
            body: '{}',
          });
          let data = null;
          try {
            data = await response.json();
          } catch {
            data = { code: 'error' };
          }
          setNotice(describeResult(data, t));
        } catch {
          setNotice({ tone: 'error', text: t('noticeInterrupted') });
        } finally {
          setBusy(false);
        }
      };

      const manualOnly = mode === 'manual';
      const canUpload = ready && enabled && manualOnly && !busy;
      const descKey = mode === 'manual' ? 'descManual' : mode === 'realtime' ? 'descRealtime' : 'descDeferred';
      const idleMs = Number.isFinite(config.idleDelayMs) && config.idleDelayMs >= 0 ? config.idleDelayMs : 600000;
      const idleLabel = idleMs < 60000
        ? t('idleSeconds').replace('{n}', String(Math.max(1, Math.round(idleMs / 1000))))
        : t('idleMinutes').replace('{n}', String(Math.max(1, Math.round(idleMs / 60000))));
      const descText = mode === 'deferred' ? t(descKey).replace('{idle}', idleLabel) : t(descKey);

      /* 每次开启都要过风险确认：开关是唯一入口，不记「已经同意过」。 */
      const requestEnable = async (next) => {
        if (!next) {
          try {
            const accepted = await setEnabled(false);
            if (accepted !== true) setNotice({ tone: 'error', text: t('noticeDisableFailed') });
            else setNotice(null);
          } catch {
            setNotice({ tone: 'error', text: t('noticeDisableFailed') });
          }
          return;
        }
        setRiskAck(false);
        setConfirming(true);
      };
      const cancelRisk = () => {
        setConfirming(false);
        setRiskAck(false);
      };
      const confirmRisk = async () => {
        setConfirming(false);
        setRiskAck(false);
        if (!(await checkKey())) {
          setNotice({ tone: 'error', text: t('noticeNoKeyOnEnable') });
          return;
        }
        try {
          const accepted = await setEnabled(true);
          if (accepted !== true) {
            setNotice({ tone: 'error', text: t('noticeConfirmFailed') });
            return;
          }
          setNotice(null);
        } catch {
          setNotice({ tone: 'error', text: t('noticeConfirmFailed') });
        }
      };
      const changeMode = async (next) => {
        try {
          const accepted = await setMode(next);
          if (accepted !== true) setNotice({ tone: 'error', text: t('noticeModeFailed') });
          else setNotice(null);
        } catch {
          setNotice({ tone: 'error', text: t('noticeModeFailed') });
        }
      };

      const riskLines = [t('riskLine1'), t('riskLine2'), t('riskLine3')];
      const riskButtons = h('div', { className: 'sla-actions' },
        h('button', { type: 'button', className: 'sla-upload', onClick: cancelRisk }, t('riskCancel')),
        h('button', { type: 'button', className: 'sla-primary', disabled: !riskAck || !ready, onClick: confirmRisk }, t('riskConfirm')),
      );
      const riskTicks = h('button', {
        type: 'button',
        role: 'checkbox',
        'aria-checked': riskAck,
        className: 'sla-check',
        autoFocus: true,
        onClick: () => setRiskAck(!riskAck),
      },
        h('span', { className: 'sla-box', 'aria-checked': riskAck, 'aria-hidden': true }, riskAck ? tick() : null),
        h('span', null, t('riskAck')),
      );

      const options = [
        { value: 'manual', label: t('modeManual') },
        { value: 'deferred', label: t('modeDeferred') },
        { value: 'realtime', label: t('modeRealtime') },
      ];

      const row = h('div', { className: 'sla-row' },
        h('div', { className: 'sla-left' },
          h('div', { className: 'sla-title' }, t('title')),
          h('div', { className: 'sla-desc' }, descText),
          enabled ? null : h('div', { className: 'sla-note' }, t('disabledNote')),
          keyState === 'missing'
            ? h('div', { className: 'sla-warn' },
              h('span', null, t('keyMissing')),
              h('button', {
                type: 'button',
                className: 'sla-link',
                onClick: () => checkKey(),
              }, t('recheck')),
            )
            : null,
          h('div', { className: 'sla-actions' },
            h('button', {
              type: 'button',
              className: 'sla-upload',
              disabled: !canUpload,
              title: manualOnly ? undefined : t('uploadHintManual'),
              onClick: uploadNow,
            }, busy ? t('uploading') : t('uploadNow')),
            notice ? h('span', { className: 'sla-notice', 'data-tone': notice.tone }, notice.text) : null,
          ),
          confirming
            ? h('div', {
              className: 'sla-risk',
              role: 'alertdialog',
              'aria-label': t('riskTitle'),
              onKeyDown: (event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation();
                  cancelRisk();
                }
              },
            },
              h('div', { className: 'sla-risk-title' }, t('riskTitle')),
              riskLines.map((line, index) => h('div', { key: index, className: 'sla-risk-line' }, line)),
              riskTicks,
              riskButtons,
            )
            : null,
        ),
        h('div', { className: 'sla-right' },
          h(ModeSelect, {
            value: mode,
            options,
            disabled: !ready,
            ariaLabel: t('modeLabel'),
            onChange: (next) => changeMode(next),
          }),
          h(Toggle, {
            checked: enabled,
            disabled: !ready,
            ariaLabel: t('enable'),
            onChange: requestEnable,
          }),
        ),
      );

      return h(React.Fragment, null,
        h('style', { 'data-plugin-css': tagId, dangerouslySetInnerHTML: { __html: css } }),
        row,
      );
    }

    const SLOT = 'settings.general.group.data.item';
    const inject = ['slots', 'locale', 'configForms'];

    function apply(ctx) {
      const locale = 'settings.sessionLogAnywhere';
      const namespace = 'dsh-session-log-upload';
      ctx.effect(() => ctx.locale.register(locale, { en, zh }));

      const form = ctx.configForms.get(namespace);
      const face = () => ({
        hooks: { config: form },
        // 返回值原样冒泡：确认流程要 await 才知道写没写进去。
        setMode: (mode) => form.set('mode', mode),
        setEnabled: (enabled) => form.set('enabled', enabled),
      });

      // 等 Host 把这条 entry 的 Config 服务出来再挂行，避免配置还没就绪时渲染出空控件。
      ctx.effect(() => ctx.configForms.whileServed([namespace], () => {
        const off = ctx.slots.inject(SLOT, () => ctx.slots.register({
          name: SLOT,
          id: namespace,
          order: 91,
          locale,
          inject: face,
        }, SettingsRow));
        return () => {
          if (typeof off === 'function') off();
        };
      }));
    }

    return { inject, apply };
  },
});
