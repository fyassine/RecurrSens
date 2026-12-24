import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Notifications, notifications } from '@mantine/notifications';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { renderWithProviders } from '../test/render';
import { appData } from '../test/appData';
import { AppDataContext } from '../context/AppDataContext';

type Reply = { status: number; data?: unknown; headers?: Record<string, string> };

let exportReply: Reply;
const exportRequests: InternalAxiosRequestConfig[] = [];
let DashboardPage: typeof import('./DashboardPage').default;

// Real API client; only the network is replaced. The adapter has to be set
// before the client creates its axios instance.
beforeAll(async () => {
  axios.defaults.adapter = async (config) => {
    let reply: Reply = { status: 200, data: [] };
    if (config.url === '/timeline/') reply = { status: 200, data: { today: '2026-01-01', center: null, entries: [], to_release: [] } };
    if (config.url === '/export/') {
      exportRequests.push(config);
      reply = exportReply;
    }
    const response = { data: reply.data, status: reply.status, statusText: '', headers: reply.headers ?? {}, config };
    if (reply.status >= 400) throw new AxiosError('failed', undefined, config, null, response);
    return response;
  };
  DashboardPage = (await import('./DashboardPage')).default;
});

const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

beforeEach(() => {
  exportRequests.length = 0;
  click.mockClear();
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => act(() => notifications.clean()));

async function downloadNew(reply: Reply) {
  exportReply = reply;
  renderWithProviders(
    <AppDataContext.Provider value={appData('CENTER_USER')}>
      <Notifications />
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    </AppDataContext.Provider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Alle neuen Sprachproben herunterladen' }));
  await waitFor(() => expect(exportRequests).toHaveLength(1));
  expect(exportRequests[0].params).toEqual({ new: 1 });
}

const zip = () => new Blob(['zip']);

describe('download of new recordings', () => {
  it('saves the ZIP and confirms', async () => {
    await downloadNew({ status: 200, data: zip(), headers: { 'x-export-filename': 'neu.zip' } });
    expect(await screen.findByText('Download gestartet.')).toBeInTheDocument();
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('neu.zip');
  });

  it('says so when there is nothing new', async () => {
    await downloadNew({ status: 204, data: new Blob([]) });
    expect(await screen.findByText('Keine neuen Sprachproben vorhanden.')).toBeInTheDocument();
    expect(click).not.toHaveBeenCalled();
  });

  it('shows the server error sent as a Blob', async () => {
    await downloadNew({ status: 502, data: new Blob([JSON.stringify({ error: 'Speicher nicht erreichbar.' })]) });
    expect(await screen.findByText('Speicher nicht erreichbar.')).toBeInTheDocument();
    expect(click).not.toHaveBeenCalled();
  });

  it('warns about recordings missing from the ZIP', async () => {
    await downloadNew({ status: 200, data: zip(), headers: { 'x-export-failed': '2' } });
    expect(await screen.findByText(/2 Aufnahmen konnten nicht abgerufen werden/)).toBeInTheDocument();
    expect(click).toHaveBeenCalled();
  });
});
