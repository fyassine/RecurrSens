import { describe, it, expect, beforeEach, vi } from 'vitest';
import axios, { type InternalAxiosRequestConfig } from 'axios';

const sent: InternalAxiosRequestConfig[] = [];

// Real axios instances and interceptors; only the network is replaced.
async function loadClient() {
  vi.resetModules();
  const { default: freshAxios } = await import('axios');
  freshAxios.defaults.adapter = async (config) => {
    sent.push(config);
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };
  return import('./client');
}

const file = new File(['x'], 'a.wav');
const originalAdapter = axios.defaults.adapter;

describe('audio upload authorization', () => {
  beforeEach(() => {
    sent.length = 0;
    localStorage.clear();
    axios.defaults.adapter = originalAdapter;
  });

  it('sends the JWT for staff and never for the patient link', async () => {
    localStorage.setItem('access_token', 'jwt');
    const client = await loadClient();
    await client.uploadAudioAsStaff('p1', file, 'a_n', 's1');
    await client.uploadAudio('p1', file, 'a_n');
    expect(sent.map((c) => c.url)).toEqual(['/p/p1/audio/upload/', '/p/p1/audio/upload/']);
    expect(sent[0].headers.Authorization).toBe('Bearer jwt');
    expect((sent[0].data as FormData).get('session_id')).toBe('s1');
    expect(sent[1].headers.Authorization).toBeUndefined();
  });

  it('refuses a staff upload without a token instead of sending it as the patient', async () => {
    const client = await loadClient();
    await expect(client.uploadAudioAsStaff('p1', file, 'a_n')).rejects.toThrow();
    expect(sent).toHaveLength(0);
  });

  it('never assumes a role', async () => {
    const client = await loadClient();
    expect(client.getUserRole()).toBeNull();
    localStorage.setItem('access_token', `x.${btoa('{}')}.y`);
    expect(client.getUserRole()).toBeNull();
    localStorage.setItem('access_token', `x.${btoa('{"role":"CENTER_USER"}')}.y`);
    expect(client.getUserRole()).toBe('CENTER_USER');
  });
});
