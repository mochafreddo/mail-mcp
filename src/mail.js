import { ImapFlow } from 'imapflow';
import { z } from 'zod';

export class MailError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const clean = z.string().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/);
const base = { mailbox: clean.default('INBOX') };
const page = { limit: z.number().int().min(1).max(50).default(20), beforeUid: z.number().int().min(1).max(4294967295).optional() };
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s => !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s);
export const schemas = {
  list: z.object({ ...base, ...page }).strict(),
  search: z.object({ ...base, ...page, filters: z.object({
    from: clean.optional(), subject: clean.optional(), text: z.string().min(1).max(500).regex(/^[^\x00-\x1f\x7f]+$/).optional(),
    since: date.optional(), before: date.optional(), unread: z.boolean().optional()
  }).strict().refine(f => Object.keys(f).length > 0, 'At least one filter is required') }).strict(),
  fetch: z.object({ ...base, uid: z.number().int().min(1).max(4294967295), uidValidity: z.string().regex(/^[1-9][0-9]{0,19}$/) }).strict()
};

export function readConfig(env = process.env) {
  const host=env.MAIL_IMAP_HOST, user=env.MAIL_IMAP_USER, pass=env.MAIL_IMAP_PASSWORD;
  if(!host||!user||!pass) throw new MailError('CONFIG_REQUIRED');
  if(!/^[A-Za-z0-9.-]+$/.test(host)||host.length>253||user.length>256||pass.length>4096||env.NODE_TLS_REJECT_UNAUTHORIZED==='0') throw new MailError('CONFIG_REJECTED');
  return {host,user,pass,allowedMailboxes:['INBOX']};
}

export function imapOptions(config) {
  return { host: config.host, port: 993, secure: true, auth: { user: config.user, pass: config.pass },
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' }, logger: false, logRaw: false,
    disableAutoIdle: true, disableCompression: true, connectionTimeout: 10000, greetingTimeout: 10000,
    socketTimeout: 15000 };
}

export function summary(message) {
  const e = message.envelope || {};
  const addresses = list => (list || []).map(a => ({ name: a.name || '', address: a.address || '' }));
  return { uid: message.uid, messageId: e.messageId || null, subject: e.subject || '', from: addresses(e.from), to: addresses(e.to),
    date: e.date?.toISOString?.() || null, size: message.size || 0, read: message.flags?.has('\\Seen') || false };
}

export class ReadOnlyMail {
  constructor({ config = () => readConfig(), clientFactory = options => new ImapFlow(options) } = {}) {
    this.config = config; this.clientFactory = clientFactory;
  }
  async session(mailbox, operation) {
    const config = this.config();
    if (!config.allowedMailboxes.includes(mailbox)) throw new MailError('MAILBOX_NOT_ALLOWED');
    const client = this.clientFactory(imapOptions(config));
    client.on('error', () => {}); // Suppress raw event errors; tool returns only fixed safe messages.
    let lock;
    let timeout;
    let expired = false;
    try {
      const work = (async () => {
        await client.connect();
        if (expired) throw new MailError('TIMEOUT');
        lock = await client.getMailboxLock(mailbox, { readOnly: true });
        if (expired) throw new MailError('TIMEOUT');
        if (client.mailbox?.readOnly !== true) throw new MailError('READ_ONLY_REQUIRED');
        return await operation(client);
      })();
      return await Promise.race([work, new Promise((_, reject) => {
        timeout = setTimeout(() => { expired = true; client.close(); reject(new MailError('TIMEOUT')); }, 30000);
      })]);
    } catch (error) {
      if (error instanceof MailError) throw error;
      // Never forward library/server errors: they can contain passwords, queries or mail data.
      throw new MailError(error?.authenticationFailed ? 'AUTH_FAILED' : 'IMAP_UNAVAILABLE');
    } finally {
      clearTimeout(timeout);
      lock?.release();
      // Close only this per-call TCP client. No web logout, mailbox CLOSE or EXPUNGE command.
      client.close();
    }
  }
}
