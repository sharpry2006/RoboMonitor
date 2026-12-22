import { api } from './api.js';
import { state } from './store.js';
import { openModal, toast } from './ui.js';
import { escapeHTML } from './utils.js';

const LABELS = { solidworks: 'SolidWorks', bambustudio: 'Bambu Studio', forum: 'RoboMaster 论坛' };

export async function launchShortcut(target) {
  const label = LABELS[target] || target;
  if (state.mode !== 'local') {
    toast('快捷启动仅在本地模式可用', 'warning');
    return;
  }
  const launch = state.status?.launch || {};
  if (target !== 'forum' && !launch[target]?.found) {
    openModal({
      title: `未找到 ${label}`,
      subtitle: '请告诉 RoboMonitor 它安装在哪里',
      iconName: 'folder',
      size: 'sm',
      body: `<p class="muted" style="line-height:1.7">可以在「设置 → 本地快捷启动」中填写 ${escapeHTML(label)} 的完整路径，或重新自动检测。快捷启动只在本地执行，不会上传服务器。</p>`,
      footer: `<button type="button" class="btn subtle" data-modal-close>稍后</button><button type="button" class="btn primary" data-go-settings>前往设置</button>`,
      onMount(modal) {
        modal.querySelector('[data-go-settings]')?.addEventListener('click', () => {
          modal.close();
          window.location.hash = '#/settings';
        });
      },
    });
    return;
  }
  try {
    toast(`正在打开 ${label}…`, 'info');
    const res = await api.post('/api/launch', { target });
    if (res?.message) toast(res.message, 'success');
    return res;
  } catch (error) {
    toast(error?.message || `无法打开 ${label}`, 'error');
    return null;
  }
}
