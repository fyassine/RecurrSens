import { vi } from 'vitest';

// A microphone and recorder for jsdom. A stopped track forgets its label and
// settings, so reading them too late shows up in the test.
export function installFakeMedia() {
  let live = true;
  const track = {
    get label() {
      return live ? 'Testmikrofon' : '';
    },
    getSettings: () => (live ? { sampleRate: 48000 } : {}),
    stop: vi.fn(() => {
      live = false;
    }),
  };
  const stream = {
    getAudioTracks: () => [track],
    getTracks: () => [track],
  } as unknown as MediaStream;
  const getUserMedia = vi.fn().mockResolvedValue(stream);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });

  class FakeMediaRecorder {
    static isTypeSupported = (type: string) => type === 'audio/mp4';
    state = 'inactive';
    mimeType = 'audio/mp4';
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    onerror: (() => void) | null = null;
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(['audio']) });
      this.onstop?.();
    }
  }
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);

  // jsdom has no pointer capture.
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.hasPointerCapture = () => false;

  return { stream, track, getUserMedia };
}
