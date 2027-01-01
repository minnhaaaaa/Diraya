/** The sand heading shared by every administration page. */
export function PageHero({ title, id, children, actions }: {
  title: string; id?: string; children?: React.ReactNode; actions?: React.ReactNode;
}) {
  return (
    <div className="page-hero">
      <img className="hero-mark" src="/diraya.svg" alt="" />
      <div>
        <h1 id={id}>{title}</h1>
        {children}
      </div>
      {actions && <div className="hero-actions">{actions}</div>}
    </div>
  );
}
