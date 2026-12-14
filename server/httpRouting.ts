import express from 'express';
import path from 'path';

export function registerApiNotFoundHandler(app: express.Express): void {
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: 'API route not found.',
      code: 'api/not-found',
    });
  });
}

export function registerSpaFallback(app: express.Express, distDir: string): void {
  app.use(express.static(distDir));
  // Express 4 uses path-to-regexp v0.x; the named wildcard syntax from
  // Express 5 (/{*splat}) is invalid here. A plain wildcard is compatible.
  app.get('*', (req, res, next) => {
    // Do not return index.html for missing JS/CSS/image assets; browsers need a real 404.
    if (path.extname(req.path)) {
      next();
      return;
    }
    res.sendFile(path.join(distDir, 'index.html'));
  });
}
