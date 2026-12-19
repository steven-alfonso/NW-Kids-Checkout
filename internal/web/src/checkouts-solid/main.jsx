import { render } from '@solidjs/web';
import { App } from './App.jsx';

const root = document.getElementById('checkouts-app');
const timeHost = document.getElementById('current-time');
const searchHost = document.getElementById('search-toggle-host');
const timeFallback = timeHost ? [...timeHost.childNodes] : [];
const searchFallback = searchHost ? [...searchHost.childNodes] : [];

if (root) {
  try {
    // Portal hosts have static fallbacks for the bundle-failure case; hand
    // the hosts to App as props and clear the fallbacks before mounting.
    timeHost?.replaceChildren();
    searchHost?.replaceChildren();
    render(() => <App timeHost={timeHost} searchHost={searchHost} />, root);
  } catch (error) {
    console.error('Could not start the checkouts page:', error);
    // Keep the header usable instead of leaving both portal hosts empty.
    timeHost?.replaceChildren(...timeFallback);
    searchHost?.replaceChildren(...searchFallback);
    root.innerHTML =
      '<div class="text-center text-gray-600 py-8">Unable to load checkouts. Refresh the page.</div>';
  }
}
