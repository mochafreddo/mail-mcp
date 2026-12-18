import { configureReceiptTests, checkReceiptAccess } from './fixtures/receipt-access.mjs';
import { previewReceiptBoundary } from '../src/receipt-boundary.js';

const {startBoundary}=previewReceiptBoundary();
configureReceiptTests(startBoundary);
const old=new Date('1969-12-31T23:59:59Z');
checkReceiptAccess(startBoundary,'all history',[old,old],[1,2]);
checkReceiptAccess(startBoundary,'missing receipt with all history',[undefined,old],null);
