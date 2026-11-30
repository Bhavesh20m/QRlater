import { createRoot } from 'react-dom/client';
import './index.css';

const container = document.getElementById('root')!;
const root = createRoot(container);
const isPermanentCardRoute = /^\/c\/[a-zA-Z0-9_-]{8,64}\/?$/.test(window.location.pathname);

if (isPermanentCardRoute) {
  // A QR scan must load only the customer experience chunk.
  import('./PublicEntry.tsx').then(({ PublicEntry }) => {
    root.render(<PublicEntry />);
  });
} else {
  import('./App.tsx').then(({ default: App }) => {
    root.render(<App />);
  });
}
