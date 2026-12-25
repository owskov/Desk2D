import type { HelpArticle } from './helpContent';

/**
 * F1 Help for the "Scripts & Macros" preview group (automation_scripting): what each language is,
 * syntax, and short copy-paste examples.
 */
export const SCRIPTING_HELP_ARTICLES: readonly HelpArticle[] = [
  {
    id: 'scripts-console',
    requiresFeatures: ['automation_scripting'],
    category: 'desktop-tips',
    categoryLabel: 'Desktop App, Performance & FAQ',
    title: 'Scripts & Macros: repeat work automatically',
    summary:
      'The Script Console runs three kinds of automation: command scripts (.scr), CAD LISP (.lsp) and JavaScript macros (.js). It opens as a side panel so your drawing stays visible.',
    keywords: ['script', 'macro', 'automation', 'console', 'lisp', 'scr', 'javascript', 'js', 'appload', 'jsrun', 'batch'],
    steps: [
      'On the Tools tab, in the group “Automation, Compare & Data”, click LISP, Run Script (for .scr files) or JS Macro. You can also type APPLOAD, SCRIPT or JSRUN.',
      'Pick the language tab at the top of the panel. Each tab keeps its own text, so switching never mixes LISP and script code.',
      'Use Load… to open a file, Example for a working sample, and Save… to download your code.',
      'Select objects first if the code should work on them: LISP (ssget) / (ssget "I") and JavaScript cad.getSelection() get the current selection.',
      'Press Run (or Ctrl+Enter). New objects go on the layer shown in the panel. One Ctrl+Z normally undoes the run. For command scripts and LISP, explicit UNDO steps or the drawing’s UNDO settings can change this.',
      'Errors show the line number and put the cursor on that line.',
    ],
    tips: [
      '.scr = the same text you would type in the command line, one command per line. No variables or loops.',
      'LISP = classic CAD programming language. (defun c:NAME …) creates a new command you can type.',
      'JavaScript = normal modern JavaScript with a small cad.* API. It runs isolated: no internet, no files, no access to other data.',
    ],
    relatedCommands: ['APPLOAD', 'SCRIPT', 'JSRUN', 'ALIASEDIT'],
  },
  {
    id: 'scripts-scr',
    requiresFeatures: ['automation_scripting'],
    category: 'desktop-tips',
    categoryLabel: 'Desktop App, Performance & FAQ',
    title: 'Command scripts (.scr): syntax and example',
    summary: 'A .scr file is a list of command-line input. Each space or new line works like pressing Enter.',
    keywords: ['scr', 'script', 'batch', 'syntax', 'example'],
    steps: [
      'Write one command and its input per line, exactly as you would type it, e.g. CIRCLE 35,60 6',
      'Coordinates are x,y without spaces. An empty line or a space means Enter.',
      'Lines starting with ; are comments.',
      'Example: LINE 0,0 200,0 200,100 0,100 C   draws a closed rectangle with LINE.',
      'You can put a LISP expression on a line, e.g. (setq r 10) and then use !r as input.',
      '-ARRAY (or -AR) asks its values one by one, as on the command line: -ARRAY L  R 2 6 1280 456 copies the last object into 2 rows and 6 columns, 1280 and 456 apart. A command that only opens a dialog in Desk2D, such as -PLOT, -INSERT or -VIEW, stops the script on that line and says why.',
    ],
    tips: [
      'If a command name is mistyped, the error says the line number and suggests the closest command (CIRCEL → CIRCLE).',
      'A script runs to its end, however long. A long script shows its progress (Line n of m); Esc or Stop ends it between two commands. What ran is kept, one Ctrl+Z undoes it, and the message names the line. LISP in a script is stopped after 10 seconds per expression.',
    ],
    relatedCommands: ['SCRIPT'],
  },
  {
    id: 'scripts-lisp',
    requiresFeatures: ['automation_scripting'],
    category: 'desktop-tips',
    categoryLabel: 'Desktop App, Performance & FAQ',
    title: 'CAD LISP (.lsp): syntax and examples',
    summary: 'LISP code is written in parentheses: (function argument …). Use it for loops, maths and your own commands.',
    keywords: ['lisp', 'cadlisp', 'defun', 'ssget', 'entget', 'entmake', 'repeat', 'while', 'foreach', 'setq', 'syntax', 'example'],
    steps: [
      'Variables: (setq r 10)   Maths: (+ 1 2) (* r 2) (sqrt 16)   Text: (strcat "Hole " (itoa 3))',
      'Loops: (repeat 6 …)  (while (< i 6) … (setq i (1+ i)))  (foreach p liste …)',
      'Draw: (command "CIRCLE" \'(50 50) 10)   Points are lists: \'(x y) or (list x y).',
      'Selections: (ssget) or (ssget "I") = objects selected before the command ran; (ssget "X" \'((0 . "CIRCLE"))) = all circles; (sslength ss), (ssname ss 0).',
      'Read and create objects: (entget e) gives a list of (code . value); (entmake (list \'(0 . "TEXT") …)) creates one on the current layer.',
      'New command: (defun c:HULLER () … (princ)) — afterwards type HULLER in the command line.',
      'With Preview features enabled, tick "Load in every drawing" after running a file to keep its commands for new drawings and the next session.',
    ],
    tips: [
      'Example – number the selected circles: (setq ss (ssget "I" \'((0 . "CIRCLE")))) (setq i 0) (repeat (sslength ss) (setq pt (cdr (assoc 10 (entget (ssname ss i))))) (entmake (list \'(0 . "TEXT") (cons 10 pt) \'(40 . 8) (cons 1 (itoa (1+ i))))) (setq i (1+ i)))',
      'Errors show the line of the expression that failed. Code that runs longer than 10 seconds (for example an endless loop) is stopped, and nothing in the drawing is changed.',
    ],
    relatedCommands: ['APPLOAD'],
  },
  {
    id: 'scripts-js',
    requiresFeatures: ['automation_scripting'],
    category: 'desktop-tips',
    categoryLabel: 'Desktop App, Performance & FAQ',
    title: 'JavaScript macros (JSRUN): the cad API',
    summary:
      'Write normal JavaScript (const, arrow functions, `template ${strings}`, JSON, classes). The macro runs in an isolated worker with no internet, files, storage or page access, and stops after 10 seconds. The macro ends when its code finishes, so await any timer (await new Promise((r) => setTimeout(r, 100))) — a callback that fires later is ignored.',
    keywords: ['javascript', 'js', 'jsrun', 'jsplugin', 'macro', 'api', 'cad.addline', 'getselection', 'sandbox'],
    steps: [
      'Draw: cad.addLine(x1, y1, x2, y2), cad.addCircle(cx, cy, r), cad.addArc(cx, cy, r, startDeg, endDeg), cad.addRect(x, y, w, h), cad.addPolyline([[x, y], …], closed), cad.addText(x, y, "text", height). Each returns the new id.',
      'Style: cad.setLayer("NAME") (created if missing), cad.setColor("#ff0000").',
      'Read: cad.getEntities({ type: "circle", layer: "0", selected: true }) and cad.getSelection() return objects with coordinates (line x1,y1,x2,y2 · circle cx,cy,r · polyline points · text x,y,text) and bbox. cad.getInfo() gives units, layers and counts. Macros only see and change objects on layers that are on and thawed (getInfo().hiddenLayers lists the others).',
      'Change: cad.move(ids, dx, dy), cad.rotate(ids, cx, cy, deg), cad.scale(ids, cx, cy, factor), cad.deleteEntities(ids).',
      'Output: cad.log(…) or console.log(…).',
      'The whole macro is one undo step. If the drawing changes while it runs, the result is discarded instead of overwriting your edit.',
    ],
    tips: [
      'Example – number the selected holes: cad.getSelection().filter((e) => e.type === "circle").forEach((h, i) => cad.addText(h.cx - 3, h.cy + 12, `${i + 1}`, 8));',
      'Load… opens .js files and Save… downloads your macro.',
    ],
    relatedCommands: ['JSRUN'],
  },
  {
    id: 'command-aliases',
    requiresFeatures: ['automation_scripting'],
    category: 'desktop-tips',
    categoryLabel: 'Desktop App, Performance & FAQ',
    title: 'Your own command shortcuts (ALIASEDIT)',
    summary: 'Make a short name for any command, e.g. HUL → CIRCLE, or a shortcut for your own LISP command.',
    keywords: ['alias', 'aliasedit', 'shortcut', 'pgp', 'acad.pgp', 'cui'],
    steps: [
      'On the Tools tab, in the group “Power Tools & Aliases”, click Aliases (or type ALIASEDIT). Type the shortcut and pick the command from the list.',
      'Desk2D checks the command exists. A LISP command must be loaded first.',
      'To call a built-in command from LISP, use its command name in (command ...). Shortcuts work at the command line and as command words in .scr files.',
      'If the shortcut already means something (for example L = LINE), you are asked before it is changed.',
      'Choose "All drawings" to keep the shortcut on this computer for every drawing, or "This drawing" to save it in the .f2d file only.',
      'Import/Export .pgp reads and writes standard CAD alias files (HUL, *CIRCLE).',
    ],
    relatedCommands: ['ALIASEDIT'],
  },
];
