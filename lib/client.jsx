import { hydrateRoot } from 'react-dom/client'

import { App } from './app.jsx'

const data = JSON.parse(
  /** @type {HTMLElement} */ (document.getElementById('portal-data'))
    .textContent,
)

hydrateRoot(
  /** @type {HTMLElement} */ (document.getElementById('root')),
  <App data={data} />,
)
