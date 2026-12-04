import { mount } from 'svelte';
import App from './App.svelte';
import { readMenuHtml } from './lib/menu.js';

const target = document.getElementById('checkouts-app');

function showInitFailure() {
    if (!target) return;
    target.replaceChildren();
    const message = document.createElement('div');
    message.className = 'text-center text-red-500 py-8';
    message.textContent = 'Unable to load checkouts. Reload the page.';
    target.append(message);
}

if (target && !window.__checkoutsInitialized) {
    window.__checkoutsInitialized = true;

    try {
        const menuHtml = readMenuHtml(document);
        target.replaceChildren();
        mount(App, { target, props: { menuHtml } });
        window.__checkoutsMounted = true;
    } catch (error) {
        console.error('Error mounting checkouts:', error);
        showInitFailure();
    }
}
