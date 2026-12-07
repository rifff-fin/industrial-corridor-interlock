import type { ReactNode } from 'react';

export function Panel(props: { title: string; meta?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={`panel ${props.className ?? ''}`}>
      <header className="panel-head">
        <h2>{props.title}</h2>
        {props.meta && <div className="panel-meta">{props.meta}</div>}
      </header>
      <div className="panel-body">{props.children}</div>
    </section>
  );
}
