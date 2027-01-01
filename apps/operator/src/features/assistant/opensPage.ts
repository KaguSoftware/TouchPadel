/**
 * Which pages the reader of an answer may open. The assistant names pages by
 * route, and its reads carry one each; the owner opens them all, a manager
 * (0475) not every one, so the thread hands its own check down and a link
 * nobody could follow is not drawn. Without a provider every page opens.
 */
import { createContext, useContext } from 'react';

export const OpensPageContext = createContext<(path: string) => boolean>(() => true);

export function useOpensPage(): (path: string) => boolean {
  return useContext(OpensPageContext);
}
