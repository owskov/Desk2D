import React from 'react';

function inline(text: string, open: (url: string) => void, attach?: (url: string) => void) {
  return text.split(/(\[[^\]\n]{1,250}\]\(https?:\/\/[^\s)]{1,4096}\)|https?:\/\/[^\s<>]+|\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((s, i) => {
    if (i % 2 === 0) return s;
    if (s.startsWith('**')) return <strong key={i}>{s.slice(2,-2)}</strong>;
    if (s.startsWith('`')) return <code key={i}>{s.slice(1,-1)}</code>;
    const match = s.match(/^\[(.+?)\]\((.+)\)$/);
    try {
      const url = new URL(match ? match[2] : s.replace(/[.,;!]$/, ''));
      if (!['https:','http:'].includes(url.protocol) || url.username || url.password) return s;
      return <React.Fragment key={i}><button className="agent-link" title={url.href} onClick={() => open(url.href)}>{match?.[1] || url.href} ↗</button>
        {attach && url.protocol === 'https:' && /\.(pdf|jpg|jpeg|png|webp)$/i.test(url.pathname) &&
          <button title={'Attach · ' + url.hostname} onClick={() => attach(url.href)}>↓ +</button>}</React.Fragment>;
    } catch { return s; }
  });
}
export function AgentMessage({ text, open, attach }: { text: string; open(url: string): void; attach?(url: string): void }) {
  // Plain React text nodes only. No raw HTML and no automatic loads of remote media.
  const lines = text.split('\n');
  const content: React.ReactNode[] = [];
  for (let i=0; i<lines.length; i++) {
    const line = lines[i];
    if (/^#{1,6} /.test(line)) {
      content.push(<strong key={i} className="agent-heading">{inline(line.replace(/^#{1,6} /,''),open,attach)}</strong>);
    } else if (line.includes('|') && /^\s*\|?\s*:?-{3,}/.test(lines[i+1] ?? '') && lines[i+1].includes('|')) {
      const rows = [line]; i++;
      while (lines[i+1]?.includes('|')) rows.push(lines[++i]);
      content.push(<div key={i} className="agent-table"><table><tbody>{rows.map((r,j) => <tr key={j}>
        {r.trim().replace(/^\||\|$/g,'').split('|').map((cell,k) => j ? <td key={k}>{inline(cell.trim(),open,attach)}</td> : <th key={k}>{inline(cell.trim(),open,attach)}</th>)}
      </tr>)}</tbody></table></div>);
    } else content.push(<React.Fragment key={i}>{i>0 && '\n'}{inline(line.replace(/^[-*] /,'• '),open,attach)}</React.Fragment>);
  }
  return <>{content}</>;
}
