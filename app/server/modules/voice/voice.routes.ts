import express from 'express';
import multer from 'multer';

import { AppError } from '@/shared/utils.js';

import type { createVoiceConfigService } from './voice-config.service.js';
import type { createVoiceTranscriptionService } from './voice-transcription.service.js';

const MAX_VOICE_AUDIO_BYTES = 25 * 1024 * 1024;

type VoiceRouterDependencies = {
  config: ReturnType<typeof createVoiceConfigService>;
  transcription: ReturnType<typeof createVoiceTranscriptionService>;
};

/** Creates Express routes for voice configuration, connectivity tests, and audio transcription. */
export function createVoiceRouter(dependencies: VoiceRouterDependencies): express.Router {
  const router = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_VOICE_AUDIO_BYTES,
      files: 1,
    },
  });

  router.get('/config', (_req, res, next) => {
    try {
      res.json({
        success: true,
        config: dependencies.config.getPublicConfig(),
      });
    } catch (error) {
      next(error);
    }
  });

  router.put('/config', (req, res, next) => {
    try {
      const config = dependencies.config.updateConfig(req.body ?? {});
      res.json({
        success: true,
        config,
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/test', async (req, res, next) => {
    try {
      const hasOverride = req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0;
      const result = await dependencies.transcription.testConnection(hasOverride ? req.body : undefined);
      res.json({
        success: true,
        ...result,
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/transcribe', upload.single('audio'), async (req, res, next) => {
    try {
      const file = req.file;
      if (!file || !file.buffer || file.buffer.length === 0) {
        throw new AppError('Audio file is required.', {
          code: 'VOICE_EMPTY_AUDIO',
          statusCode: 400,
        });
      }

      const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt : undefined;
      const language = typeof req.body?.language === 'string' ? req.body.language : undefined;
      const result = await dependencies.transcription.transcribeAudioChunk({
        buffer: file.buffer,
        mimeType: file.mimetype || 'audio/wav',
        filename: file.originalname || 'audio.wav',
        prompt,
        language,
      });
      res.json({
        success: true,
        text: result.text,
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
