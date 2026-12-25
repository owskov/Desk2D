import { beforeAll, describe, expect, it } from 'vitest';
import { commandHistoryLine, commandOptionLabel, commandPrompt, liveCommandText } from './commandDisplay';
import { loadAppLanguage, trUi } from './i18n';
import runner from '../../engine/commandRunner.ts?raw';

const RESTORE = ' Use RESTORECORNER to restore the sharp corner.';

// Every FILLET/TEXT prompt literal in the engine, with each ${…} expression replaced by a sample value.
function promptsInEngine(): string[] {
  const found = new Set<string>();
  for (const match of runner.matchAll(/prompt: (`[^`]*`|'[^']*')/g)) {
    const raw = match[1].slice(1, -1);
    if (!/^(?:FILLET|TEXT)[ (]/.test(raw)) continue;
    if (raw.includes("${state.textCentered ? 'center' : 'start'}")) {
      for (const point of ['center', 'start']) found.add(raw.replace("${state.textCentered ? 'center' : 'start'}", point).replace(/\$\{[^}]*\}/g, '7.5'));
    } else found.add(raw.replace(/\$\{[^}]*\}/g, '25'));
  }
  return [...found];
}

const logs = [
  'FILLET: Applied radius 25.', `FILLET: Applied radius 2.5.${RESTORE}`,
  'FILLET: Applied radius 25 (removed 2 invalidated constraint(s)).', `FILLET: Applied radius 25 (removed 1 invalidated constraint(s)).${RESTORE}`,
  'FILLET: Sharp corner created.', 'FILLET: Sharp corner created (removed 3 invalidated constraint(s)).',
  'FILLET: Applied radius 4 between line and arc.', 'FILLET: Applied radius 4 between line and arc (removed 1 invalidated constraint(s)).',
  'FILLET: Cannot apply radius 999 (radius too large for segments or lines are parallel).',
  'FILLET: Cannot apply radius 999 between selected line and arc.',
  'FILLET (Polyline): Rounded polyline corners with radius 25.',
  'FILLET (Polyline): Rounded polyline corners with radius 25 (removed 4 invalidated constraint(s)).',
  'FILLET (Polyline): Radius 999 is too large for polyline segments — no corners modified.',
  'FILLET (Polyline): Made 4 rounded corner(s) sharp.',
  'FILLET (Polyline): Made 4 rounded corner(s) sharp (removed 2 invalidated constraint(s)).',
  'FILLET (Polyline): No rounded corners to make sharp — polyline unchanged.',
  'FILLET: Click a Line or Arc entity (or choose Polyline option).', 'FILLET (Polyline): Click a Polyline to round all corners.',
  'FILLET: Object is on a locked layer.', 'FILLET: Parametric FIX constraint prevents filleting anchored line.',
  'FILLET: Parametric FIX constraint prevents filleting anchored object.',
  'FILLET (Polyline): Parametric FIX constraint prevents filleting anchored polyline.',
  'FILLET (Polyline): Rejected because retained parametric constraints could not be satisfied.',
  'FILLET: Rejected because retained parametric constraints could not be satisfied.',
  'FILLET: Select two lines, a line and an arc, or choose Polyline option.', 'TEXT cancelled.',
];

describe('FILLET and TEXT instructions with live values in Turkish and Simplified Chinese', () => {
  beforeAll(async () => {
    await Promise.all(['tr', 'zh', 'de'].map((lang) => loadAppLanguage(lang as 'tr' | 'zh' | 'de')));
  });

  it('finds every FILLET and TEXT prompt in the engine', () => {
    const prompts = promptsInEngine();
    expect(prompts.length).toBeGreaterThanOrEqual(10);
    for (const lang of ['tr', 'zh'] as const) {
      for (const prompt of prompts) {
        const shown = commandPrompt({ prompt }, lang);
        expect(shown, `${lang}: ${prompt}`).not.toBe(prompt);
        expect(shown.startsWith(prompt.split(' ')[0] + ' ')).toBe(true);
        for (const value of prompt.match(/\d+(?:\.\d+)?/g) ?? []) expect(shown).toContain(value);
        for (const option of prompt.match(/\[[^\]]*\]/g) ?? []) expect(shown).toContain(option);
      }
    }
  });

  it.each(['tr', 'zh'] as const)('translates FILLET and TEXT history lines in %s', (lang) => {
    for (const line of logs) {
      const shown = commandHistoryLine(line, lang);
      expect(shown, line).not.toBe(line);
      expect(shown.startsWith(line.split(/[ :]/)[0])).toBe(true);
      for (const value of line.match(/\d+(?:\.\d+)?/g) ?? []) expect(shown).toContain(value);
      expect(shown).not.toMatch(/\{v\d\}/);
    }
    expect(commandHistoryLine(`FILLET: Applied radius 25.${RESTORE}`, lang)).toContain('RESTORECORNER');
  });

  it('keeps typed text, style names and invalid input exactly as entered', () => {
    const typed = 'TEXT created: "İıŞğ  中文图纸  半径 25 {v0}" [Standard 2].';
    expect(commandHistoryLine(typed, 'tr')).toBe('TEXT oluşturuldu: "İıŞğ  中文图纸  半径 25 {v0}" [Standard 2].');
    expect(commandHistoryLine('TEXT created: "R 25".', 'zh')).toBe('TEXT 已创建："R 25"。');
    expect(commandHistoryLine('Invalid input "abc" for FILLET.', 'tr')).toBe('FILLET için geçersiz giriş: "abc".');
    expect(commandHistoryLine('Invalid input "x" for FILLET.', 'zh')).toBe('FILLET 的输入无效："x"。');
    expect(commandHistoryLine('Invalid input "x" for CHAMFER.', 'tr')).toBe('CHAMFER için geçersiz giriş: "x".');
    expect(commandHistoryLine('FILLET: Finished — starting RESTORECORNER.', 'tr')).toBe('FILLET: Bitti — RESTORECORNER başlatılıyor.');
    expect(commandHistoryLine('FILLET: Finished — starting RESTORECORNER.', 'zh')).toBe('FILLET：已结束 — 正在启动 RESTORECORNER。');
    expect(commandHistoryLine('Invalid input "abc" for FILLET.', 'da')).toBe('Ugyldig indtastning til FILLET: "abc".');
    expect(commandHistoryLine('Invalid input "-5" for FILLET.', 'da')).toBe('Ugyldig indtastning til FILLET: "-5".');
    expect(commandHistoryLine('Invalid input "abc" for FILLET.', 'en')).toBe('Invalid input "abc" for FILLET.');
    expect(commandHistoryLine('Invalid input "x" for CHAMFER.', 'da')).toBe('Ugyldig indtastning til CHAMFER: "x".');  // B2 (fe3ac688) translates the line for every command
  });

  it('shows the actual Turkish and Chinese wording', () => {
    expect(commandPrompt({ prompt: 'FILLET (R=25) Select second line, arc, or circle:' }, 'tr')).toBe('FILLET (R=25) İkinci çizgiyi, yayı veya daireyi seçin:');
    expect(commandPrompt({ prompt: 'FILLET (R=25) Select second line, arc, or circle:' }, 'zh')).toBe('FILLET (R=25) 选择第二条直线、圆弧或圆：');
    expect(commandPrompt({ prompt: 'TEXT Specify start point (Height=11) or [Height/Center]:' }, 'zh')).toBe('TEXT 指定起点 (高度=11) 或 [Height/Center]：');
    expect(commandHistoryLine('FILLET: Applied radius 25.', 'tr')).toBe('FILLET: 25 yarıçapı uygulandı.');
    expect(trUi('R=0 (Sharp)', 'zh', 'option')).toBe('R=0（尖角）');
    expect(trUi('Polyline', 'tr', 'option')).toBe('Çoklu çizgi');
  });

  it('labels TEXT Center as text alignment and ARC Center as the arc centre in Chinese', () => {
    expect(commandOptionLabel('Center', 'TEXT', 'zh')).toBe('居中');
    expect(commandOptionLabel('Center', 'ARC', 'zh')).toBe('圆心');
    expect(commandOptionLabel('Height', 'TEXT', 'zh')).toBe('高度');
    expect(commandOptionLabel('R=0 (Sharp)', 'FILLET', 'zh')).toBe('R=0（尖角）');
    expect(commandOptionLabel('Center', 'TEXT', 'tr')).toBe('Merkez');
    expect(commandOptionLabel('Center', 'TEXT', 'en')).toBe('Center');
    expect(commandOptionLabel('Center', 'TEXT', 'de')).toBe(trUi('Center', 'de', 'option'));
  });

  it('leaves English unchanged and the other languages on their catalog keys', () => {
    const prompt = 'FILLET (R=25) Select second line, arc, or circle:';
    expect(commandPrompt({ prompt }, 'en')).toBe(prompt);
    // F9 (bank-f-033-02): the other languages show the prompt from its prompt.* catalog key; only da/tr/zh fill live templates.
    expect(commandPrompt({ prompt }, 'de')).toBe('FILLET (R=25) Zweite Linie, zweiten Bogen oder Kreis wählen:');
    // Since #297 the result line itself comes from the catalog in every language; only the live texts stay da/tr/zh.
    expect(commandHistoryLine('FILLET: Applied radius 25.', 'de')).toBe('FILLET: Radius 25 angewendet.');
    expect(liveCommandText(prompt, 'de', 'prompt')).toBeNull();
    expect(liveCommandText('FILLETRAD: Enter new fillet radius:', 'tr', 'prompt')).toBeNull();
    expect(trUi('Polyline', 'de', 'option')).toBe(trUi('Polyline', 'de'));
  });
});
