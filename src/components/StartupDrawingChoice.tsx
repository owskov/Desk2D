import { trUi, type AppLanguage } from '@core/i18n';

// Shown next to the tabs while the sample drawing that opened at startup is still untouched. It says that the
// sample opens at every start, lets the user start blank next time, confirms that choice and can take it back.
// The same choice lives in Quick setup and in Settings → Startup & defaults ("Start with").
export function StartupDrawingChoice({ next, lang, onChange }: {
  next: 'sample' | 'blank';
  lang: AppLanguage;
  onChange: (drawing: 'sample' | 'blank') => void;
}) {
  const tr = (text: string) => trUi(text, lang);
  const settings = tr('You can also change this in Settings → Startup & defaults · Welcome screen.');
  if (next === 'blank') {
    return <div className="startup-choice">
      <span className="startup-choice-hint" role="status">{tr('Next start: blank drawing.')}</span>
      <button type="button" className="mini-btn" onClick={() => onChange('sample')}
        title={`${tr('Open this sample drawing at every start again.')} ${settings}`}>
        {tr('Keep the sample')}
      </button>
    </div>;
  }
  return <div className="startup-choice">
    <span className="startup-choice-hint" id="startup-choice-hint">{tr('This sample drawing opens at every start.')}</span>
    <button type="button" className="mini-btn" aria-describedby="startup-choice-hint" onClick={() => onChange('blank')}
      title={`${tr('Open an empty drawing the next time Desk2D starts. This drawing stays open.')} ${settings}`}>
      {tr('Start blank next time')}
    </button>
  </div>;
}
