import React, { useState } from 'react';
import { Menu, Moon, Sun, X } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';

export type PublicPageRoute = 'home' | 'opportunities' | 'businesses' | 'projects' | 'scholarships' | 'terms' | 'privacy';

interface PublicHeaderProps {
  currentPage: PublicPageRoute;
  onNavigate: (page: PublicPageRoute) => void;
  onOpenAuth: (mode: 'login' | 'register') => void;
  onEnterDashboard: () => void;
}

export function PublicHeader({
  currentPage,
  onNavigate,
  onOpenAuth,
  onEnterDashboard,
}: PublicHeaderProps) {
  const { theme, toggleTheme } = useTheme();
  const { firebaseUser } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);

  const navItems: Array<{ id: PublicPageRoute; label: string }> = [
    { id: 'opportunities', label: 'Jobs & Hiring' },
    { id: 'businesses', label: 'Find Businesses' },
    { id: 'projects', label: 'Browse Projects' },
    { id: 'scholarships', label: 'Scholarships' },
  ];

  const scrollToSection = (hash: string) => {
    if (currentPage !== 'home') {
      onNavigate('home');
      setTimeout(() => {
        document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth' });
      }, 60);
    } else {
      document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth' });
    }
    setMobileOpen(false);
  };

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200/80 dark:border-white/[0.08] bg-[#FAFAFC]/90 dark:bg-[#080B14]/90 backdrop-blur-md">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Single-element brand wordmark */}
        <button
          onClick={() => {
            onNavigate('home');
            setMobileOpen(false);
          }}
          className="font-display text-lg font-bold tracking-tight text-slate-950 dark:text-white whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded"
        >
          ClientHunt AI
        </button>

        {/* Zone 2: Concise single-line navigation links */}
        <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-300">
          {navItems.map((item) => (
            <button
              key={item.id}
              onClick={() => onNavigate(item.id)}
              className={`whitespace-nowrap shrink-0 transition-colors duration-150 cursor-pointer pb-0.5 border-b-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded-xs ${
                currentPage === item.id
                  ? 'text-blue-600 dark:text-blue-400 border-blue-600 dark:border-blue-400'
                  : 'border-transparent hover:text-slate-950 dark:hover:text-white hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              {item.label}
            </button>
          ))}
          <button
            onClick={() => scrollToSection('pricing')}
            className="whitespace-nowrap shrink-0 hover:text-slate-950 dark:hover:text-white hover:border-slate-300 dark:hover:border-slate-700 transition-colors duration-150 cursor-pointer pb-0.5 border-b-2 border-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded-xs"
          >
            Pricing
          </button>
        </nav>

        {/* Zone 3: 1 Primary Action (+ accessible theme toggle) */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            onClick={toggleTheme}
            className="p-2.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-white/[0.06] transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          {firebaseUser ? (
            <button
              onClick={onEnterDashboard}
              className="hidden sm:inline-flex items-center px-4 py-2 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#080B14]"
            >
              Open Dashboard
            </button>
          ) : (
            <button
              onClick={() => onOpenAuth('register')}
              className="hidden sm:inline-flex items-center px-4 py-2 text-sm font-semibold rounded-lg bg-slate-950 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-500 text-white transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#080B14]"
            >
              Start Finding Clients
            </button>
          )}

          <button
            onClick={() => setMobileOpen((o) => !o)}
            className="md:hidden p-2.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-white/[0.06] cursor-pointer"
            aria-label="Toggle navigation menu"
          >
            {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {mobileOpen && (
        <div className="md:hidden border-t border-slate-200 dark:border-white/[0.08] bg-[#FAFAFC] dark:bg-[#080B14] px-4 py-4 space-y-2">
          {navItems.map((item) => (
            <button
              key={item.id}
              onClick={() => {
                onNavigate(item.id);
                setMobileOpen(false);
              }}
              className="block w-full text-left px-3 py-2.5 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/[0.06]"
            >
              {item.label}
            </button>
          ))}
          <button
            onClick={() => scrollToSection('pricing')}
            className="block w-full text-left px-3 py-2.5 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/[0.06]"
          >
            Pricing
          </button>
          <div className="pt-2 border-t border-slate-200 dark:border-white/[0.08]">
            {firebaseUser ? (
              <button
                onClick={() => {
                  setMobileOpen(false);
                  onEnterDashboard();
                }}
                className="w-full px-4 py-2.5 text-sm font-semibold rounded-lg bg-blue-600 text-white"
              >
                Open Dashboard
              </button>
            ) : (
              <button
                onClick={() => {
                  setMobileOpen(false);
                  onOpenAuth('register');
                }}
                className="w-full px-4 py-2.5 text-sm font-semibold rounded-lg bg-slate-950 dark:bg-blue-600 text-white"
              >
                Start Finding Clients
              </button>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
