import { registerRootComponent } from 'expo';
import { installGlobalErrorHandlers } from './src/diagnostics/report';
import Root from './src/ui/Root';

// Before anything renders: uncaught JS errors and unhandled promise rejections are
// recorded locally (src/diagnostics/report.ts).
installGlobalErrorHandlers();

registerRootComponent(Root);
