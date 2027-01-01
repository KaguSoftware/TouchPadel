/**
 * The assistant on every page (plan §5.1): a sheet on the inline-end side,
 * opened from the rail footer or Ctrl/⌘ K, so "where is …" can be asked from
 * anywhere and the answer's page links keep the section rail.
 *
 * Every signed-in staff member may open it (owner call 2026-10-16), but what
 * it holds depends on who: staff ALWAYS get the free AI (FreeThread, Groq,
 * pages and how-to only, no business data); the owner and a manager (0475)
 * get the paid Thread unless they picked "The free AI" (useAssistantMode).
 * "Open full page" and the paid new-chat button follow the /assistant page's
 * own check.
 *
 * Mounted once in the shell. The open paid conversation lives in
 * sessionStorage so a reload lands on the same chat; a new paid chat reads
 * nothing until the owner picks (owner call 2026-10-20, NEW_CHAT_SCOPES).
 * Closing the sheet unmounts the thread but not a paid answer it is reading:
 * the stream lives in chatStreams.ts and the reopened sheet shows it again.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import type { AssistantScope } from '@touch/core/assistant/tools';
import { useAuth } from '../../lib/auth';
import { useLocale } from '../../lib/i18n';
import { Button, trapTab } from '../../components/ui';
import { Icon } from '../../components/icons';
import { useOwnsScreen } from '../../lib/screenOwner';
import { Thread } from './Thread';
import { FreeThread } from './FreeThread';
import { useAssistantMode } from './useAssistantMode';
import { resetChatStreams, resetNewChat } from './chatStreams';
import { FreeChatList } from './FreeChatList';
import { useFreeChats } from './freeChats';
import { NEW_CHAT_SCOPES, loadSessionConversation, saveSessionConversation } from './scopes';

interface DrawerContextValue {
  open: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
  toggleDrawer: () => void;
  /** Whether this station's signed-in person may use the assistant at all. */
  allowed: boolean;
}

const DrawerContext = createContext<DrawerContextValue | null>(null);

export function useAssistantDrawer(): DrawerContextValue {
  const ctx = useContext(DrawerContext);
  if (!ctx) throw new Error('useAssistantDrawer outside AssistantDrawerProvider');
  return ctx;
}

export function useAssistantDrawerOrNull(): DrawerContextValue | null {
  return useContext(DrawerContext);
}

export function AssistantDrawerProvider({ children }: { children: ReactNode }) {
  const { staff, session } = useAuth();
  // Everyone signed in: staff get the free AI, the owner and a manager the paid one or the free one.
  const allowed = !!staff;
  // The streams (chatStreams.ts) outlive the drawer on purpose, but not the
  // person: when whoever is signed in changes, stop and forget them all.
  // Since 0475 the next person may be a manager with chats of their own, so
  // the open chat and every chat read so far (kept 24 h, main.tsx) go too.
  const qc = useQueryClient();
  const userId = session?.user.id ?? null;
  useEffect(
    () => () => {
      resetChatStreams();
      if (!userId) return;
      saveSessionConversation(null);
      qc.removeQueries({ queryKey: ['assistant'] });
    },
    [userId, qc],
  );
  const [open, setOpen] = useState(false);
  const openDrawer = useCallback(() => setOpen(true), []);
  const closeDrawer = useCallback(() => setOpen(false), []);
  const toggleDrawer = useCallback(() => setOpen((o) => !o), []);

  // Ctrl/⌘ K anywhere. Not while typing into a field with its own Ctrl+K.
  useEffect(() => {
    if (!allowed) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [allowed]);

  useEffect(() => {
    if (!allowed) setOpen(false);
  }, [allowed]);

  const value = useMemo(() => ({ open: open && allowed, openDrawer, closeDrawer, toggleDrawer, allowed }), [open, allowed, openDrawer, closeDrawer, toggleDrawer]);
  return <DrawerContext.Provider value={value}>{children}</DrawerContext.Provider>;
}

/**
 * Longest we wait for the exit animation's `animationend` before dropping the
 * sheet anyway. Past --tp-dur-fast (160ms) with room to spare.
 */
const EXIT_FALLBACK_MS = 320;

export function AssistantDrawer() {
  const drawer = useAssistantDrawerOrNull();
  const open = drawer?.open ?? false;
  // The sheet outlives `open` by one animation: unmounting the moment the
  // context flips would rip the node out before a single frame of the exit
  // ran, which is why closing used to be instant while opening was not.
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) setMounted(true);
  }, [open]);
  if (!mounted || !drawer) return null;
  return <DrawerSheet open={open} onClose={drawer.closeDrawer} onExited={() => setMounted(false)} />;
}

function DrawerSheet({ open, onClose, onExited }: { open: boolean; onClose: () => void; onExited: () => void }) {
  const { tr } = useLocale();
  const { mode, canUsePaid } = useAssistantMode();
  const paid = mode === 'paid';
  const panel = useRef<HTMLDivElement>(null);
  const [conversationId, setConversationId] = useState<string | null>(() => loadSessionConversation());
  const [newScopes, setNewScopes] = useState<AssistantScope[]>(() => [...NEW_CHAT_SCOPES]);

  // The sheet runs to the top edge, so its header sits where the macOS drag
  // strip would be. This stands the strip down for as long as it is open.
  useOwnsScreen();

  const pick = (id: string | null) => {
    setConversationId(id);
    saveSessionConversation(id);
    if (id === null) {
      setNewScopes([...NEW_CHAT_SCOPES]);
      // New chat is the start screen, even after a first question that failed (chatStreams.resetNewChat).
      resetNewChat();
    }
  };

  // The free AI's saved chats (freeChats.ts, this person's, on this computer):
  // the drawer is where staff meet the free AI, so they open and delete them
  // here too, not only on the owner's /assistant page (2026-11-12).
  const { staff } = useAuth();
  const free = useFreeChats(staff?.id ?? '');
  const [freeChatsOpen, setFreeChatsOpen] = useState(false);
  const freeChatsLabel = tr('ws.assistantFree.chats.open');

  // The exit animation. `open` has already flipped false by the time we see
  // it here — AssistantDrawer holds us mounted for exactly this long — so the
  // closing flag is just `!open`, and when the sheet's own animationend lands
  // we tell it to let go.
  const closing = !open;
  // Held in a ref so a re-render underneath us (the thread streaming a reply)
  // cannot re-arm the effect and push the fallback deadline back out.
  const exitedRef = useRef(onExited);
  exitedRef.current = onExited;
  useEffect(() => {
    if (!closing) return;
    const node = panel.current;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      exitedRef.current();
    };
    // animationend bubbles, and the thread below animates rows of its own
    // (.tp-rise on each message, the skeleton sweep), so only the sheet's OWN
    // exit may end it.
    const onEnd = (e: AnimationEvent) => {
      if (e.target === node) finish();
    };
    node?.addEventListener('animationend', onEnd);
    // Reduced motion collapses the animation to 0.01ms and a backgrounded tab
    // may never fire the event, so the sheet is never stranded on screen.
    const timer = window.setTimeout(finish, EXIT_FALLBACK_MS);
    return () => {
      node?.removeEventListener('animationend', onEnd);
      window.clearTimeout(timer);
    };
  }, [closing]);

  // Focus lands in the sheet, on the question box when the thread put it
  // there (its effect runs first), else on the sheet itself; on close it goes
  // back to whatever opened it. Escape closes; Tab stays inside. The opener is
  // read during the first render, before any child effect moves focus.
  const [opener] = useState(() => (typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null)));
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    if (!el.contains(document.activeElement)) el.focus();
    return () => {
      if (opener && opener.isConnected) opener.focus?.();
    };
  }, [opener]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
    } else if (e.key === 'Tab') {
      trapTab(e, panel.current);
    }
  };

  return (
    <>
      <div
        className="tp-sheet-scrim"
        data-closing={closing ? '' : undefined}
        onClick={onClose}
        aria-hidden="true"
        style={{ position: 'fixed', inset: 0, background: 'var(--tp-scrim, rgba(0,0,0,0.25))', zIndex: 'var(--tp-z-overlay)' as CSSProperties['zIndex'] }}
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={tr('ws.owner.assistant.title')}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="tp-sheet-inline"
        data-closing={closing ? '' : undefined}
        data-assistant-drawer=""
        style={{
          position: 'fixed',
          insetBlockStart: 0,
          // The composer stays above the on-screen keyboard (TouchKeyboard).
          insetBlockEnd: 'var(--tp-osk-inset, 0px)',
          insetInlineEnd: 0,
          inlineSize: 'min(30rem, 100vw)',
          background: 'var(--tp-surface)',
          borderInlineStart: '1px solid var(--tp-border)',
          boxShadow: 'var(--tp-shadow-lg, 0 0 2rem rgba(0,0,0,0.2))',
          // One above its own scrim. A Modal opened from inside the sheet is
          // --tp-z-overlay too and later in DOM order, so it still wins.
          zIndex: 'var(--tp-z-overlay-raised)' as CSSProperties['zIndex'],
          display: 'flex',
          flexDirection: 'column',
          paddingBlock: 'var(--tp-sp-3)',
          paddingInline: 'var(--tp-sp-3)',
          gap: 'var(--tp-sp-2)',
          outline: 'none',
        }}
      >
        <header style={{ display: 'flex', alignItems: 'center', gap: 'var(--tp-sp-2)' }}>
          <Icon name="spark" size={18} />
          <h2 style={{ fontSize: 'var(--tp-fs-lg)', fontWeight: 700, margin: 0, flex: 1 }}>{tr('ws.owner.assistant.title')}</h2>
          {paid && <Button size="sm" kind="ghost" icon="plus" onClick={() => pick(null)} title={tr('ws.owner.assistant.newChat')} aria-label={tr('ws.owner.assistant.newChat')} />}
          {!paid && (
            <Button
              size="sm"
              kind={freeChatsOpen ? 'soft' : 'ghost'}
              icon={freeChatsOpen ? 'panelClose' : 'panelOpen'}
              onClick={() => setFreeChatsOpen((o) => !o)}
              aria-pressed={freeChatsOpen}
              title={tr(freeChatsOpen ? 'ws.assistantFree.chats.hide' : 'ws.assistantFree.chats.show')}
              data-testid="assistant.free.chats"
            >
              {freeChatsLabel}
              {free.chats.length > 0 && <span style={{ color: 'var(--tp-muted-fg)', fontWeight: 400 }}>{`⁨${free.chats.length}⁩`}</span>}
            </Button>
          )}
          {/* The full page is the owner's; FreeThread carries its own "New chat". */}
          {canUsePaid && (
            <Link
              to={paid && conversationId ? '/assistant/$id' : '/assistant'}
              params={(paid && conversationId ? { id: conversationId } : {}) as never}
              className="tp-link"
              onClick={onClose}
              style={{ fontSize: 'var(--tp-fs-sm)', display: 'inline-flex', alignItems: 'center', gap: 'var(--tp-sp-1)' }}
            >
              <Icon name="expand" size={14} />
              {tr('ws.owner.assistant.openFullPage')}
            </Link>
          )}
          <Button size="sm" kind="ghost" icon="x" onClick={onClose} aria-label={tr('ws.owner.assistant.close')} title={tr('ws.owner.assistant.close')} />
        </header>
        <div style={{ flex: 1, minBlockSize: 0 }}>
          {paid ? (
            <Thread conversationId={conversationId} onConversation={(id) => pick(id)} newScopes={newScopes} onNewScopesChange={setNewScopes} compact autoFocus onNavigate={onClose} />
          ) : freeChatsOpen ? (
            // The list in place of the thread (not a dialog over it): pick one to go back to it, or start a new one.
            <div data-free-chats-panel="" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--tp-sp-2)', blockSize: '100%', minBlockSize: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--tp-sp-2)' }}>
                <h3 style={{ margin: 0, flex: 1, fontSize: 'var(--tp-fs-md)', fontWeight: 700 }}>{tr('ws.assistantFree.chats.title')}</h3>
                <Button
                  kind="primary"
                  size="sm"
                  icon="plus"
                  className="tp-assistant-green tp-assistant-new"
                  onClick={() => {
                    free.startNew();
                    setFreeChatsOpen(false);
                  }}
                  data-testid="assistant.free.chats.new"
                >
                  {tr('ws.assistantFree.newChat')}
                </Button>
              </div>
              <FreeChatList
                chats={free.chats}
                activeId={free.activeId}
                onSelect={(id) => {
                  free.select(id);
                  setFreeChatsOpen(false);
                }}
                onDelete={free.remove}
              />
            </div>
          ) : (
            <FreeThread compact autoFocus onNavigate={onClose} />
          )}
        </div>
      </div>
    </>
  );
}
