// Dev-only entry of /preview.html: the dashboard without a backend.
import './stubApi';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MantineProvider } from '@mantine/core';
import { ModalsProvider } from '@mantine/modals';
import { Notifications } from '@mantine/notifications';
import '../index.css';
import { theme } from '../theme';
import PreviewApp from './PreviewApp';

const param = new URLSearchParams(window.location.search).get('scheme');
const scheme = param === 'dark' || param === 'light' ? param : undefined;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MantineProvider theme={theme} defaultColorScheme="auto" forceColorScheme={scheme}>
      <ModalsProvider>
        <Notifications position="top-right" />
        <PreviewApp scheme={scheme} />
      </ModalsProvider>
    </MantineProvider>
  </StrictMode>,
);
