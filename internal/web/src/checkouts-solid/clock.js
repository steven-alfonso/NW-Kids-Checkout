import { createContext, useContext } from 'solid-js';

// One shared 1s tick for every clock-driven label on the page. The App root
// owns the signal and interval; leaves read it through context, so a tick
// updates only the text nodes subscribed to it and never re-renders a row.
// Default-less context: useContext throws when no Provider is present.
export const ClockContext = createContext();

export function useClock() {
  return useContext(ClockContext);
}
