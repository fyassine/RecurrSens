import { LogOut } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import Topbar from './Topbar';
import { NAV_ITEMS, isNavActive } from './navItems';
import { useShellActions } from './useShellActions';
import NavLinkItem from './NavLinkItem';

/** Slim top bar plus a floating-pill dock in its own row, so it covers no content. */
export default function AppShell({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const { logout } = useShellActions();

  return (
    <div
      className="grid h-dvh"
      style={{
        gridTemplateRows: '56px minmax(0, 1fr) auto',
        gridTemplateColumns: 'minmax(0, 1fr)',
        gridTemplateAreas: '"topbar" "main" "dock"',
      }}
    >
      <Topbar />
      <main className="min-w-0 overflow-auto [scrollbar-gutter:stable] bg-[var(--app-bg)] p-4 md:p-6" style={{ gridArea: 'main' }}>
        {children}
      </main>

      <div className="flex justify-center bg-[var(--app-bg)] py-2" style={{ gridArea: 'dock' }}>
        <nav
          aria-label="Hauptnavigation"
          className="flex items-center gap-1 rounded-full border border-white/10 bg-brand-900/95 p-1.5 text-white shadow-xl backdrop-blur"
        >
          {NAV_ITEMS.map((item) => {
            const active = isNavActive(pathname, item.matchPrefixes);
            return (
              <NavLinkItem
                key={item.path}
                to={item.path}
                icon={item.icon}
                label={item.label}
                active={active}
                hideLabelOnSmall
                className={`flex h-11 items-center gap-2 rounded-full px-4 text-sm font-medium no-underline transition-colors ${
                  active ? 'bg-white/20 text-white' : 'text-white/75 hover:bg-white/10 hover:text-white'
                }`}
              />
            );
          })}
          <span className="mx-1 h-6 w-px bg-white/20" aria-hidden="true" />
          <button
            type="button"
            onClick={logout}
            aria-label="Abmelden"
            title="Abmelden"
            className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/75 hover:bg-white/10 hover:text-white"
          >
            <LogOut size={18} />
          </button>
        </nav>
      </div>
    </div>
  );
}
