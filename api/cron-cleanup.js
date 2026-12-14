// Daily Cron Job (15-day incomplete test image cleanup)
import { sbAnon } from '../lib/supabase.js';
import { deleteStoredObjects } from '../lib/attachments.js';

export default async function handler(req, res) {
  try {
    const expected = process.env.CRON_SECRET;
    const auth = req.headers?.authorization || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!expected || bearer !== expected) {
      return res.status(401).json({ error: 'Unauthorized cron call' });
    }

    const { data, error } = await sbAnon().rpc('cron_cleanup_expired_attachments', {
      p_cron_secret: expected,
    });
    if (error) return res.status(500).json({ error: error.message });

    const deletedObjects = Array.isArray(data?.deletedObjects) ? data.deletedObjects : [];
    if (deletedObjects.length) {
      await deleteStoredObjects(deletedObjects);
    }

    return res.status(200).json({ ok: true, expiredCount: deletedObjects.length });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
}
