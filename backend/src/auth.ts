import { initializeApp, getApps } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import type { Request, Response, NextFunction } from 'express'

const projectId = process.env.FIREBASE_PROJECT_ID || ''

if (!getApps().length) {
  initializeApp(projectId ? { projectId } : undefined)
}

export interface AuthedRequest extends Request {
  uid?: string
}

/**
 * Verifies a Firebase Auth ID token if provided in `Authorization: Bearer <token>`.
 * When `REQUIRE_FIREBASE_AUTH=true`, rejects unauthenticated requests with 401.
 */
export async function verifyFirebaseAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const requireAuth = process.env.REQUIRE_FIREBASE_AUTH === 'true'
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''

  if (!token) {
    if (requireAuth) {
      res.status(401).json({ error: 'Authentication required. Please sign in with Google in Contextos.' })
      return
    }
    next()
    return
  }

  try {
    const decoded = await getAuth().verifyIdToken(token)
    req.uid = decoded.uid
    next()
  } catch (err) {
    if (requireAuth) {
      res.status(401).json({ error: 'Invalid or expired Firebase auth token.' })
      return
    }
    next()
  }
}
