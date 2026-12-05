import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as ReactDOMClient from 'react-dom/client';
import * as jsxRuntime from 'react/jsx-runtime';

import {
  Badge,
  Button,
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
  Input,
  Tooltip,
} from '@/shared/ui';
import { ICON_NAMES } from '@/modules/plugins/sharedIcons';
import {
  EmptyState,
  Icon,
  Select,
  Slider,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@/modules/plugins/sharedUi';

/**
 * Shared React runtime (`shared-react-18`). A plugin built with the SDK's Vite
 * preset imports `react`, `react-dom`, `react-dom/client`, `react/jsx-runtime`
 * and `@claudeweb/ui` from here instead of bundling its own copy, so its views
 * share ClaudeWeb's React instance, theme tokens and components. Switch, Select,
 * Slider, Tabs, EmptyState and Icon came later (capability `shared-ui-v2`).
 */
export type ClaudeWebSharedRuntime = Readonly<{
  version: 1;
  reactVersion: string;
  react: typeof React;
  'react-dom': typeof ReactDOM;
  'react-dom/client': typeof ReactDOMClient;
  'react/jsx-runtime': typeof jsxRuntime;
  ui: Readonly<Record<string, unknown>>;
}>;

type SharedRuntimeHost = Window & { __CLAUDEWEB_SHARED__?: ClaudeWebSharedRuntime };

/** Publishes the shared runtime on `window`; called once before the app renders. */
export function installPluginSharedRuntime(): void {
  if (typeof window === 'undefined' || (window as SharedRuntimeHost).__CLAUDEWEB_SHARED__) return;
  const runtime: ClaudeWebSharedRuntime = Object.freeze({
    version: 1 as const,
    reactVersion: React.version,
    react: React,
    'react-dom': ReactDOM,
    'react-dom/client': ReactDOMClient,
    'react/jsx-runtime': jsxRuntime,
    ui: Object.freeze({
      Badge,
      Button,
      Card,
      CardContent,
      CardFooter,
      CardHeader,
      CardTitle,
      Dialog,
      DialogContent,
      DialogTitle,
      DialogTrigger,
      Input,
      Tooltip,
      // shared-ui-v2
      EmptyState,
      Icon,
      ICON_NAMES,
      Select,
      Slider,
      Switch,
      Tabs,
      TabsContent,
      TabsList,
      TabsTrigger,
    }),
  });
  Object.defineProperty(window, '__CLAUDEWEB_SHARED__', { value: runtime, configurable: false, writable: false });
}
