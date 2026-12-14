import React, { useEffect, useState } from 'react';

export interface DrawingImport {
  id: number;
  name: string;
  startedAt: number;
  phase: 'read' | 'parse' | 'index' | 'display';
  percent: number | null;
  controller: AbortController;
}

function Elapsed({ startedAt }: {startedAt: number}) {
  const seconds = () => Math.floor((performance.now() - startedAt) / 1000);
  const [elapsed, setElapsed] = useState(seconds);
  useEffect(() => {
    const timer = window.setInterval(() => setElapsed(seconds()), 250);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  return <span className="import-time" role="timer" aria-live="off" data-testid="import-elapsed">
    {String(Math.floor(elapsed / 60)).padStart(2, '0')}:{String(elapsed % 60).padStart(2, '0')}
  </span>;
}

export function ImportProgress({progress, da}: {progress: DrawingImport; da: boolean}) {
  const {name, phase, percent, controller, startedAt} = progress;
  const stage = {
    read: da ? 'Læser fil' : 'Reading file',
    parse: da ? 'Indlæser DXF' : 'Loading DXF',
    index: da ? 'Opbygger tegningsindeks' : 'Indexing drawing',
    display: da ? 'Klargør til visning' : 'Preparing for display',
  }[phase];
  return <div className="cli-import-overlay">
    <div className="sw-update-banner import-progress-banner" role="status" aria-live="polite" data-testid="import-progress" data-phase={phase}>
      <span className="import-spinner" aria-hidden="true"/>
      <div className="import-progress-banner__body">
        <strong className="import-filename" title={name}>{da ? 'Åbner' : 'Opening'} "{name}"</strong>
        <div className="import-details">
          <span>{stage}{percent !== null && ` · ${percent} %`}</span>
          <Elapsed key={progress.id} startedAt={startedAt}/>
        </div>
        <div className="update-progress-track" role="progressbar" aria-label={stage}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
          <div className="update-progress-fill" style={{width: percent === null ? '35%' : `${percent}%`}}/>
        </div>
      </div>
      {phase !== 'display' && <button type="button" className="sw-update-banner__btn"
        data-testid="import-progress-cancel" onClick={() => controller.abort()}>
        {da ? 'Annullér' : 'Cancel'}
      </button>}
    </div>
  </div>;
}
