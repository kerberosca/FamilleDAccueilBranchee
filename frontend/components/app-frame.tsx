"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "./ui/button";
import { useAuth } from "../lib/auth-context";
import { apiGet, apiPost } from "../lib/api";
import { getRoleFromAccessToken } from "../lib/jwt-role";
import { useDevMode } from "../lib/dev-mode";
import { useMaintenance } from "../lib/maintenance-context";
import { CookieBanner } from "./cookie-banner";
import { MaintenancePage } from "./maintenance-page";

const IS_FAMILY_DEMO = process.env.NEXT_PUBLIC_DEMO_MODE === "true";

function NavLink({
  href,
  children,
  onClick,
}: {
  href: string;
  children: React.ReactNode;
  onClick?: (e: React.MouseEvent) => void;
}) {
  const pathname = usePathname();
  const active = pathname === href || (href !== "/" && pathname.startsWith(`${href}/`));
  return (
    <Link
      href={href}
      aria-current={pathname === href ? "page" : undefined}
      onClick={onClick}
      className={`
        relative rounded-lg px-3 py-2.5 text-sm font-medium no-underline transition-all duration-200
        hover:text-white
        ${active ? "text-cyan-400" : "text-slate-400"}
      `}
    >
      {active && (
        <span
          className="absolute bottom-0 left-1/2 h-0.5 w-6 -translate-x-1/2 rounded-full bg-cyan-400 shadow-[0_0_12px_rgba(34,211,238,0.6)]"
          aria-hidden
        />
      )}
      <span className="relative">{children}</span>
    </Link>
  );
}

export function AppFrame({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { accessToken, isAuthenticated, logout, setTokens } = useAuth();
  const { isDevMode, setDevMode } = useDevMode();
  const { maintenance } = useMaintenance();
  const pathname = usePathname();
  const userRole = getRoleFromAccessToken(accessToken);
  const canUseProfile = userRole === "FAMILY" || userRole === "RESOURCE" || userRole === "ADMIN";
  const canUseSearch = !isAuthenticated || userRole === "FAMILY" || userRole === "ADMIN";
  const canUseMessages = userRole === "FAMILY" || userRole === "RESOURCE" || userRole === "ADMIN";
  const canUseAdmin = userRole === "ADMIN";
  const [availableRoles, setAvailableRoles] = useState<string[]>([]);
  const [switchingRole, setSwitchingRole] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);

  useEffect(() => {
    if (!accessToken) { setAvailableRoles([]); return; }
    let cancelled = false;
    void apiGet<{ availableRoles?: string[] }>("/users/me", { token: accessToken })
      .then((me) => { if (!cancelled) setAvailableRoles(me.availableRoles ?? []); })
      .catch(() => { if (!cancelled) setAvailableRoles([]); });
    return () => { cancelled = true; };
  }, [accessToken]);

  const switchAccountSpace = async () => {
    if (!accessToken || !confirmNavigationIfDirty()) return;
    const role = userRole === "FAMILY" ? "RESOURCE" : "FAMILY";
    setSwitchingRole(true);
    setSwitchError(null);
    try {
      const response = await apiPost<{ accessToken: string }>("/auth/active-role", { token: accessToken, body: { role } });
      setTokens(response.accessToken, null);
      router.push("/me");
    } catch (error) {
      setSwitchError(error instanceof Error ? error.message : "Changement d’espace impossible.");
    } finally {
      setSwitchingRole(false);
    }
  };

  const [loggingOut, setLoggingOut] = useState(false);
  const [logoSrc, setLogoSrc] = useState("/images/logo.png");
  const [logoError, setLogoError] = useState(false);

  if (maintenance === true && pathname !== "/admin" && pathname !== "/login") {
    return <MaintenancePage />;
  }

  const confirmNavigationIfDirty = () => {
    const hasUnsavedChanges = Boolean((window as { __fabUnsavedChanges?: boolean }).__fabUnsavedChanges);
    if (!hasUnsavedChanges) return true;
    return window.confirm("Tu as des modifications non enregistrées. Quitter cette page ?");
  };

  const handleNavClick = (e: React.MouseEvent) => {
    if (!confirmNavigationIfDirty()) e.preventDefault();
  };

  const handleLogout = async () => {
    if (!confirmNavigationIfDirty()) return;
    setLoggingOut(true);
    await logout();
    setLoggingOut(false);
    router.push(IS_FAMILY_DEMO ? "/" : isDevMode ? "/dev" : "/login");
  };

  const switchView = () => {
    setDevMode(!isDevMode);
    window.location.reload();
  };

  return (
    <div className="min-h-screen">
      {IS_FAMILY_DEMO ? (
        <div className="bg-[#f8c27f] px-4 py-2 text-center text-xs font-semibold text-[#21183f] sm:text-sm">
          DÉMONSTRATION FAMILLES · Profils fictifs · Aucun paiement · Comptes supprimés après environ 24 heures
        </div>
      ) : null}
      <header className="sticky top-0 z-50 border-b border-slate-800/80 bg-slate-950/80 backdrop-blur-xl">
        <div
          className="absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-cyan-500/40 to-transparent"
          aria-hidden
        />
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-3 sm:px-8">
          <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-10">
            <Link
              href="/"
              onClick={handleNavClick}
              className="flex items-center gap-2 no-underline outline-none focus-visible:ring-2 focus-visible:ring-cyan-500/50 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
            >
              {!logoError && (
                <Image
                  src={logoSrc}
                  alt=""
                  width={52}
                  height={52}
                  className="h-[52px] w-auto object-contain"
                  onError={() => {
                    if (logoSrc === "/images/logo.png") {
                      setLogoSrc("/images/Logo.png");
                    } else {
                      setLogoError(true);
                    }
                  }}
                  unoptimized
                />
              )}
              <span className="text-xl font-bold tracking-tight text-white">FAB</span>
              <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.6)]" aria-hidden />
            </Link>
            <nav className="flex flex-wrap items-center gap-0.5 sm:gap-1" aria-label="Navigation principale">
              {IS_FAMILY_DEMO ? (
                <>
                  <NavLink href="/" onClick={handleNavClick}>Accueil</NavLink>
                  {isAuthenticated && canUseSearch && <NavLink href="/search" onClick={handleNavClick}>Recherche</NavLink>}
                  {canUseMessages && <NavLink href="/messages" onClick={handleNavClick}>Messages</NavLink>}
                  {canUseProfile && <NavLink href="/me" onClick={handleNavClick}>Mon profil</NavLink>}
                  <a href="https://familledaccueilbranchee.ca/" className="px-3 py-2.5 text-sm font-medium text-slate-300 no-underline hover:text-white">Site principal ↗</a>
                </>
              ) : (
                <>
                  <NavLink href="/" onClick={handleNavClick}>Accueil</NavLink>
                  {!isAuthenticated && <NavLink href="/onboarding" onClick={handleNavClick}>Premiers pas</NavLink>}
                  {!isAuthenticated && <NavLink href="/login" onClick={handleNavClick}>Connexion</NavLink>}
                  {isDevMode && <NavLink href="/dev" onClick={handleNavClick}>Dev</NavLink>}
                  {canUseProfile && <NavLink href="/me" onClick={handleNavClick}>Mon profil</NavLink>}
                  {userRole === "RESOURCE" && <NavLink href="/me/formation" onClick={handleNavClick}>Formation</NavLink>}
                  {canUseSearch && <NavLink href="/search" onClick={handleNavClick}>Recherche</NavLink>}
                  {canUseMessages && <NavLink href="/messages" onClick={handleNavClick}>Messages</NavLink>}
                  {canUseAdmin && <NavLink href="/admin" onClick={handleNavClick}>Admin</NavLink>}
                </>
              )}
            </nav>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-3">
            {availableRoles.includes("FAMILY") && availableRoles.includes("RESOURCE") && userRole !== "ADMIN" ? (
              <button type="button" onClick={switchAccountSpace} disabled={switchingRole}
                className="rounded-lg border border-cyan-500/50 bg-[#1d1840] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#292358] disabled:opacity-50">
                {switchingRole ? "Changement…" : userRole === "FAMILY" ? "Espace Famille · Passer en Allié" : "Espace Allié · Passer en Famille"}
              </button>
            ) : null}
            {switchError ? <span role="alert" className="text-xs text-red-300">{switchError}</span> : null}
            {!IS_FAMILY_DEMO && (
              <Link
                href="/infolettre"
                onClick={handleNavClick}
                className="rounded-lg bg-[#f17d55] px-3 py-2 text-xs font-semibold text-white no-underline transition-colors hover:bg-[#df6d46] sm:px-4 sm:text-sm"
              >
                Infolettre
              </Link>
            )}
            <span
              className="rounded-full border border-slate-600/80 bg-slate-800/60 px-3 py-1.5 text-xs font-medium text-slate-300 backdrop-blur-sm"
              title={isAuthenticated ? "Session connectée" : "Session invitée"}
            >
              {IS_FAMILY_DEMO ? isAuthenticated ? "Visite démo" : "Démo" : isAuthenticated ? "Connecté" : "Invité"}
            </span>
            {!IS_FAMILY_DEMO && process.env.NODE_ENV !== "production" && (
              <button
                type="button"
                onClick={switchView}
                className="rounded-lg border border-slate-600/80 bg-slate-800/60 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition-all hover:border-cyan-500/40 hover:bg-slate-700/80 hover:text-slate-100"
                title={isDevMode ? "Passer en vue prod" : "Passer en vue dev"}
              >
                {isDevMode ? "Vue prod" : "Vue dev"}
              </button>
            )}
            {isAuthenticated && (
              <Button
                type="button"
                variant="secondary"
                className="px-4 py-1.5 text-xs font-medium"
                onClick={handleLogout}
                disabled={loggingOut}
              >
                {loggingOut ? "Déconnexion…" : "Déconnexion"}
              </Button>
            )}
          </div>
        </div>
      </header>
      <div className="relative flex min-h-[calc(100vh-4rem)] flex-col">
        <div className="flex-1">{children}</div>
        <footer className="mt-auto border-t border-slate-800/80 bg-slate-950/80 px-4 py-4 backdrop-blur-sm">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-x-6 gap-y-2 text-center text-sm text-slate-400 sm:justify-between">
            <span>© FAB — Famille d&apos;accueil branchée</span>
            {IS_FAMILY_DEMO ? (
              <span>Profils et messages fictifs · N&apos;entrez pas de renseignements personnels</span>
            ) : <nav className="flex flex-wrap items-center justify-center gap-x-6 gap-y-1" aria-label="Liens légaux">
              <Link href="/infolettre" className="text-slate-400 no-underline hover:text-cyan-400">
                Infolettre
              </Link>
              <Link href="/confidentialite" className="text-slate-400 no-underline hover:text-cyan-400">
                Confidentialité
              </Link>
              <Link href="/droits" className="text-slate-400 no-underline hover:text-cyan-400">
                Vos droits
              </Link>
              <Link href="/confidentialite#cookies" className="text-slate-400 no-underline hover:text-cyan-400">
                Cookies
              </Link>
              <Link href="/cgu" className="text-slate-400 no-underline hover:text-cyan-400">
                CGU
              </Link>
              <Link href="/mentions-legales" className="text-slate-400 no-underline hover:text-cyan-400">
                Mentions légales
              </Link>
              <Link href="/accessibilite" className="text-slate-400 no-underline hover:text-cyan-400">
                Accessibilité
              </Link>
              <a href="mailto:info@formeduc.ca" className="text-slate-400 no-underline hover:text-cyan-400">
                Contact
              </a>
            </nav>}
          </div>
        </footer>
      </div>
      {!IS_FAMILY_DEMO ? <CookieBanner /> : null}
    </div>
  );
}
