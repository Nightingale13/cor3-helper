import { rememberDetails } from './panel-collapse.js';

document.querySelectorAll('details[id]').forEach(panel => rememberDetails(panel));
