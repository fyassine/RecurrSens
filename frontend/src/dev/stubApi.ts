// Answers every request from the fixtures. Import this before `api/client`:
// axios instances copy the default adapter when they are created.
import axios, { AxiosError, type AxiosAdapter, type AxiosResponse } from 'axios';
import { centers, patients, release, timeline } from './fixtures';

const adapter: AxiosAdapter = async (config) => {
  const url = config.url ?? '';
  const method = config.method ?? 'get';
  const reply = (data: unknown, status = 200): AxiosResponse => ({
    data: typeof data === 'object' && !(data instanceof Blob) ? structuredClone(data) : data,
    status,
    statusText: 'OK',
    headers: {},
    config,
  });

  if (method === 'get' && url === '/patients/') return reply(patients);
  if (method === 'get' && url === '/centers/') return reply(centers);
  if (method === 'get' && url === '/timeline/') return reply(timeline(config.params?.center));
  if (method === 'get' && url === '/export/') return reply('', 204);
  if (method === 'get' && url.endsWith('/pdf/')) {
    return reply(new Blob(['Vorschau: kein PDF'], { type: 'text/plain' }));
  }
  // The timeline keeps hidden cards off itself until the page is reloaded.
  if (method === 'post' && url.endsWith('/hide-from-timeline/')) return reply('', 204);
  const released = method === 'post' && url.match(/^\/patients\/([^/]+)\/release-post-op\/$/);
  if (released) {
    const patient = release(released[1]);
    if (patient) return reply(patient);
  }
  const deleted = method === 'delete' && url.match(/^\/patients\/([^/]+)\/$/);
  if (deleted) {
    const index = patients.findIndex((p) => p.id === deleted[1]);
    if (index >= 0) patients.splice(index, 1);
    return reply('', 204);
  }
  const message = 'In der Vorschau nicht verfügbar.';
  throw new AxiosError(message, undefined, config, undefined, reply({ error: message }, 404));
};

axios.defaults.adapter = adapter;
