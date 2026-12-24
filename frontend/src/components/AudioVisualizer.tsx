import { useRef, useEffect } from 'react';
import { nextEnvelope, waveformScale } from '../utils/waveform';

// Keeps the stroke inside the canvas at full height.
const STROKE_PADDING = 2;

export default function AudioVisualizer({ stream }: { stream: MediaStream }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animationFrameRef = useRef<number | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);

  useEffect(() => {
    if (!canvasRef.current || !stream) return;

    const canvas = canvasRef.current;
    const canvasCtx = canvas.getContext('2d');
    if (!canvasCtx) return;

    const audioContext = new AudioContext();
    const analyser = audioContext.createAnalyser();
    const source = audioContext.createMediaStreamSource(stream);

    analyser.fftSize = 1024;
    source.connect(analyser);
    audioContextRef.current = audioContext;
    // iOS starts the context suspended after an async getUserMedia.
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});

    const samples = new Float32Array(analyser.fftSize);
    let envelope = 0;

    const draw = () => {
      animationFrameRef.current = requestAnimationFrame(draw);
      analyser.getFloatTimeDomainData(samples);
      envelope = nextEnvelope(envelope, samples);
      const scale = waveformScale(envelope);

      canvasCtx.clearRect(0, 0, canvas.width, canvas.height);
      canvasCtx.lineWidth = 2;
      // Mitred corners would spike past the padding.
      canvasCtx.lineJoin = 'round';
      canvasCtx.strokeStyle = '#1565c0';
      canvasCtx.beginPath();

      const middle = canvas.height / 2;
      const amplitude = middle - STROKE_PADDING;
      const sliceWidth = canvas.width / (samples.length - 1);

      for (let i = 0; i < samples.length; i++) {
        const y = middle + samples[i] * scale * amplitude;
        if (i === 0) canvasCtx.moveTo(0, y);
        else canvasCtx.lineTo(i * sliceWidth, y);
      }

      canvasCtx.stroke();
    };

    draw();

    return () => {
      if (animationFrameRef.current) cancelAnimationFrame(animationFrameRef.current);
      audioContext.close();
    };
  }, [stream]);

  return (
    <div className="flex justify-center">
      <canvas
        ref={canvasRef}
        width={300}
        height={60}
        className="rounded-lg bg-gray-100 dark:bg-gray-800"
        style={{ width: 300, height: 60 }}
      />
    </div>
  );
}
