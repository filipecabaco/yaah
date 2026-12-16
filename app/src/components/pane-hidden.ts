// Whether a pane is out of sight behind a zoomed pane (components/panes.tsx sets it per pane). It stays
// mounted there, laid out but invisible, so what polls (diffs, editors, live UI sources) checks this.
import { createContext, useContext } from "react";

export const PaneHidden = createContext(false);

/** Whether the pane this is in is behind a zoomed pane: polling can wait until it shows. */
export const usePaneHidden = () => useContext(PaneHidden);
