import test from 'node:test';
import assert from 'node:assert/strict';
import {readConfig,imapOptions} from '../src/mail.js';
import {accountConfig} from '../src/accounts.js';
const env={MAIL_MCP_ACCOUNT:'primary',MAIL_MCP_HOST:'imap.example.invalid',MAIL_MCP_USER:'user@example.invalid',MAIL_MCP_PASSWORD:'synthetic-only'};
test('administrator settings select connection; aliases, invalid hosts and insecure TLS fail closed',()=>{
 assert.equal(accountConfig('primary',env).user,'user@example.invalid');
 for(const override of [{MAIL_MCP_HOST:'bad\nhost'},{MAIL_MCP_USER:'bad\nuser'},{MAIL_MCP_PORT:'143'},{NODE_TLS_REJECT_UNAUTHORIZED:'0'},{MAIL_MCP_PASSWORD:''}])assert.throws(()=>readConfig({...env,...override}));
 assert.throws(()=>accountConfig('other',env));
 const options=imapOptions(readConfig(env));assert.equal(options.port,993);assert.equal(options.secure,true);assert.equal(options.tls.rejectUnauthorized,true);assert.equal(options.logger,false);
});
