// Preact + htm, served from /vendor via the import map in each page. No build step.
import { h, render } from 'preact';
import htm from 'htm';

export { render };
export * from 'preact/hooks';
/** @type {(strings: TemplateStringsArray, ...values: any[]) => any} */
export const html = /** @type {any} */ (htm).bind(h);
