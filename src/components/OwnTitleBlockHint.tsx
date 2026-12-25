import React from 'react';
import type { OwnTitleBlockFinding } from '@core/titleBlockDetect';
import { useUiI18n } from './UiLanguageContext';

/**
 * One short line under "Include Engineering Title Block" in the PDF dialog and Publish PDF: why Desk2D's title block
 * is off (the drawing has its own), that it is printed in addition when ticked anyway, or that the drawing may have
 * its own (unsure: the choice stays, check the preview). Nothing when the drawing has none.
 */
export function OwnTitleBlockHint({ finding, on, testId }: { finding: OwnTitleBlockFinding; on: boolean; testId: string }) {
  const { tr, trFmt } = useUiI18n();
  let text: string | null = null;
  if (finding.status === 'found') {
    if (on) {
      text = finding.kind === 'sheet'
        ? tr("Desk2D's title block will be printed over the sheet's own content.")
        : tr("Desk2D's title block will be printed in addition to the drawing's own.");
    } else if (finding.kind === 'sheet') {
      text = tr("This sheet already has its own content where the title block goes, so Desk2D's title block is off.");
    } else if (finding.kind === 'desk2d') {
      text = tr('This drawing already has a Desk2D title block, so the extra one is off.');
    } else if (finding.kind === 'attributes' && finding.name) {
      text = trFmt("This drawing has its own title block (block “{name}”), so Desk2D's is off.", { name: finding.name });
    } else {
      text = tr("This drawing has its own title block drawn with lines and text, so Desk2D's is off.");
    }
  } else if (finding.status === 'unsure' && on) {
    text = tr("This drawing may have its own title block. Check the preview before you add Desk2D's.");
  }
  if (!text) return null;
  return (
    <span className="prop-hint" data-testid={testId} data-own-title-block={finding.status} role="status">
      {text}
    </span>
  );
}
