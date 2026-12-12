import jwt from 'jsonwebtoken';

export function createAuthMiddleware(secret) {
  return function authenticate(req, res, next) {
    const [scheme, token] = (req.get('authorization') || '').split(' ');
    if (scheme !== 'Bearer' || !token) {
      return res.status(401).json({ error: 'Please sign in' });
    }

    try {
      const payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
      if (typeof payload.sub !== 'string') throw new Error('Invalid token subject');
      req.owner = payload.sub;
      return next();
    } catch {
      return res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    }
  };
}
