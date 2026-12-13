import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './app.css';

import { mount } from 'svelte';

import App from './App.svelte';

const target = document.getElementById('app');
if (target === null) {
  throw new Error('Root mount element #app was not found.');
}

const app = mount(App, { target });

export default app;
