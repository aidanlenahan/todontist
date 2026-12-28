/**
 * Openers for the big dialogs. Their code is loaded the first time one opens, so it doesn't slow
 * down starting the app. (Offline too: the service worker has already stored every file.)
 */
import { showToast } from './ui/toast.js';

function opener<F extends (...args: never[]) => unknown>(load: () => Promise<F>) {
  return (...args: Parameters<F>): void => {
    load()
      .then((open) => open(...args))
      .catch((e: unknown) => {
        console.error(e);
        showToast({
          message: 'Couldn’t open that.',
          tone: 'error',
          action: { label: 'Reload', run: () => location.reload() },
        });
      });
  };
}

export const openSettings = opener(() => import('./settings/Settings.js').then((m) => m.openSettings));
export const openNotificationSettings = opener(() =>
  import('./shell/NotificationSettings.js').then((m) => m.openNotificationSettings),
);
export const openPalette = opener(() => import('./palette/CommandPalette.js').then((m) => m.openPalette));
export const openShortcutsHelp = opener(() =>
  import('./shell/ShortcutsHelp.js').then((m) => m.openShortcutsHelp),
);
export const openTemplates = opener(() =>
  import('./templates/TemplatesDialog.js').then((m) => m.openTemplates),
);
export const exportProject = opener(() =>
  import('./templates/TemplatesDialog.js').then((m) => m.exportProject),
);
export const saveAsTemplate = opener(() =>
  import('./templates/TemplatesDialog.js').then((m) => m.saveAsTemplate),
);
export const openLabelEditor = opener(() =>
  import('./views/FiltersLabels.js').then((m) => m.openLabelEditor),
);
export const openFilterEditor = opener(() =>
  import('./views/FiltersLabels.js').then((m) => m.openFilterEditor),
);
