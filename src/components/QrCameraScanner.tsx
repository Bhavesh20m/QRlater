import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  Camera,
  CameraOff,
  Flashlight,
  Keyboard,
  RefreshCw,
  ScanLine,
  Search,
} from 'lucide-react';
import { Button } from './ui/button.tsx';
import { Input } from './ui/input.tsx';

interface QrCameraScannerProps {
  onDetected: (rawValue: string) => void;
  disabled?: boolean;
}

export function QrCameraScanner({ onDetected, disabled = false }: QrCameraScannerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);

  const [scanning, setScanning] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [manualValue, setManualValue] = useState('');

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setScanning(false);
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  const scanFrame = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || !streamRef.current) return;

    if (video.readyState === video.HAVE_ENOUGH_DATA && video.videoWidth > 0 && video.videoHeight > 0) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const decoded = jsQR(imgData.data, imgData.width, imgData.height, {
          inversionAttempts: 'dontInvert',
        });
        if (decoded?.data) {
          stopCamera();
          onDetected(decoded.data);
          return;
        }
      }
    }

    rafRef.current = requestAnimationFrame(scanFrame);
  }, [onDetected, stopCamera]);

  const startCamera = useCallback(
    async (mode: 'environment' | 'user' = facingMode) => {
      stopCamera();
      setCameraError(null);

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError(
          'Camera access is unavailable in this browser or requires HTTPS. Use Manual Card ID entry below.'
        );
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        });
        streamRef.current = stream;

        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play();
        }

        const track = stream.getVideoTracks()[0];
        if (track && typeof track.getCapabilities === 'function') {
          const caps = track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean };
          setTorchSupported(Boolean(caps?.torch));
        }

        setScanning(true);
        rafRef.current = requestAnimationFrame(scanFrame);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Camera permission denied.';
        setCameraError(
          `Could not open camera (${msg}). Grant camera permission on HTTPS or enter the Card ID manually below.`
        );
        stopCamera();
      }
    },
    [facingMode, scanFrame, stopCamera]
  );

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet & { torch: boolean }],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const switchCamera = () => {
    const next = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    if (scanning) {
      void startCamera(next);
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualValue.trim() || disabled) return;
    onDetected(manualValue.trim());
  };

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-slate-200 bg-slate-950 overflow-hidden">
        <div className="relative aspect-[16/10] sm:aspect-video w-full flex items-center justify-center">
          <video
            ref={videoRef}
            playsInline
            muted
            className={`w-full h-full object-cover ${scanning ? 'block' : 'hidden'}`}
          />
          <canvas ref={canvasRef} className="hidden" />

          {scanning ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="w-56 h-56 sm:w-64 sm:h-64 rounded-2xl border-2 border-indigo-400 shadow-[0_0_0_9999px_rgba(15,23,42,0.45)] flex items-center justify-center">
                <div className="w-full h-0.5 bg-indigo-400/80 animate-pulse" />
              </div>
            </div>
          ) : (
            <div className="p-8 text-center max-w-md">
              <div className="mx-auto w-14 h-14 rounded-2xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-300 flex items-center justify-center mb-4">
                <ScanLine className="h-7 w-7" />
              </div>
              <h3 className="text-base font-semibold text-white">Camera Ready on Demand</h3>
              <p className="mt-1.5 text-sm text-slate-300">
                Click &ldquo;SCAN YOUR CARD&rdquo; to request camera permission and scan the QR code in front of you.
              </p>
              <Button
                type="button"
                size="lg"
                className="mt-5 bg-indigo-600 hover:bg-indigo-500 text-white font-semibold tracking-wide"
                disabled={disabled}
                onClick={() => void startCamera(facingMode)}
              >
                <Camera className="h-5 w-5 mr-2" />
                SCAN YOUR CARD
              </Button>
            </div>
          )}
        </div>

        {scanning && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-slate-900 border-t border-slate-800">
            <div className="flex items-center gap-2 text-xs text-slate-300">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              Align card QR inside the frame
            </div>
            <div className="flex items-center gap-2">
              {torchSupported && (
                <Button type="button" size="sm" variant="secondary" onClick={() => void toggleTorch()}>
                  <Flashlight className="h-4 w-4 mr-1.5" />
                  {torchOn ? 'Light Off' : 'Flashlight'}
                </Button>
              )}
              <Button type="button" size="sm" variant="secondary" onClick={switchCamera}>
                <RefreshCw className="h-4 w-4 mr-1.5" />
                Switch Camera
              </Button>
              <Button type="button" size="sm" variant="destructive" onClick={stopCamera}>
                <CameraOff className="h-4 w-4 mr-1.5" />
                Stop
              </Button>
            </div>
          </div>
        )}
      </div>

      {cameraError && (
        <div
          role="alert"
          className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          {cameraError}
        </div>
      )}

      <form
        onSubmit={handleManualSubmit}
        className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col sm:flex-row sm:items-end gap-3"
      >
        <div className="flex-1">
          <label
            htmlFor="manual-card-lookup"
            className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5"
          >
            <Keyboard className="h-3.5 w-3.5" />
            Manual Card ID or Permanent URL Fallback
          </label>
          <Input
            id="manual-card-lookup"
            value={manualValue}
            onChange={(e) => setManualValue(e.target.value)}
            placeholder="Enter Card ID (e.g. NFC-2026-0001) or paste /c/slug URL"
            disabled={disabled}
          />
        </div>
        <Button type="submit" variant="outline" disabled={disabled || !manualValue.trim()}>
          <Search className="h-4 w-4 mr-2" />
          Identify Card
        </Button>
      </form>
    </div>
  );
}
