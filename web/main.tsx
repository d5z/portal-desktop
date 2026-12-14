import './language';
import { createRoot } from 'react-dom/client';
import { WebApp } from './page';
import './styles.scss';
import { InstallController } from './install';

const installation = new InstallController(window);
installation.start();
createRoot(document.getElementById('root')!).render(<WebApp installation={installation} />);
