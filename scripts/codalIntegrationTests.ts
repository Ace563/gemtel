import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import * as schema from '../src/db/schema.ts';
import {
  classifyCodalLetter,
  computeCodalLetterDocId,
  computeCodalSymbolDocId,
  detectDisclosureGroup,
  extractLetterCode,
  extractStructuredMetricsFromText,
  fetchCodalLettersForSymbol,
  normalizePersianSymbol,
  sanitizeAllowedCodalUrl,
  verifyTickersAgainstCachedLetters,
} from '../server/codalService.ts';
import { upsertCodalMetricIdempotent } from '../server/codalRouter.ts';

async function runTests() {
  const results: string[] = [];

  // 1. Persian symbol normalization + ASCII-safe Firestore doc IDs
  const norm1 = normalizePersianSymbol('#فولادِ مبارکه');
  const norm2 = normalizePersianSymbol('فولاد');
  const normArabic = normalizePersianSymbol('كشتي');
  assert.equal(norm2, 'فولاد');
  assert.equal(normArabic, 'کشتی');
  assert.ok(norm1.startsWith('فولاد'));
  const symId1 = computeCodalSymbolDocId('فولاد');
  const symId2 = computeCodalSymbolDocId('فولاد ');
  assert.equal(symId1, symId2);
  assert.match(symId1, /^sym_[a-f0-9]{16}$/);
  assert.match(computeCodalLetterDocId(123456), /^cdl_123456$/);
  results.push('PASS 1: Persian normalization & ASCII-safe doc IDs');

  // 2. Letter code extraction, classification & group detection
  assert.equal(extractLetterCode('افشای اطلاعات بااهمیت (گروه الف) - ن-۲۰'), 'ن-20');
  assert.equal(classifyCodalLetter('افشای اطلاعات بااهمیت (گروه الف) - ن-۲۰'), 'material_disclosure');
  assert.equal(detectDisclosureGroup('افشای اطلاعات بااهمیت (گروه الف) - ن-۲۰'), 'A');
  assert.equal(detectDisclosureGroup('افشای اطلاعات بااهمیت گروه ب'), 'B');
  assert.equal(classifyCodalLetter('گزارش فعالیت ماهانه دوره ۱ ماهه منتهی به ۱۴۰۵/۰۸/۳۰ - ن-۳۰'), 'monthly_activity');
  assert.equal(classifyCodalLetter('اطلاعات و صورت‌های مالی میان‌دوره‌ای ۶ ماهه - ن-۱۰'), 'financial_statement');
  assert.equal(classifyCodalLetter('تصمیمات مجمع عمومی فوق‌العاده افزایش سرمایه - ن-۵۲'), 'assembly_capital');
  assert.equal(classifyCodalLetter('آگهی مزایده ساختمان اداری متفرقه'), null);
  results.push('PASS 2: Codal letter code & 4-category classification');

  // 3. Strict URL allowlist (SSRF & XSS protection)
  assert.equal(
    sanitizeAllowedCodalUrl('https://codal.ir/Reports/Decision.aspx?LetterSerial=999'),
    'https://codal.ir/Reports/Decision.aspx?LetterSerial=999'
  );
  assert.equal(
    sanitizeAllowedCodalUrl('/Reports/Decision.aspx?LetterSerial=999'),
    'https://www.codal.ir/Reports/Decision.aspx?LetterSerial=999'
  );
  assert.equal(sanitizeAllowedCodalUrl('javascript:alert(1)'), undefined);
  assert.equal(sanitizeAllowedCodalUrl('https://evil.example.com/Reports/1'), undefined);
  assert.equal(sanitizeAllowedCodalUrl('https://codal.ir.evil.com/fake'), undefined);
  assert.equal(sanitizeAllowedCodalUrl('data:text/html,<script>alert(1)</script>'), undefined);
  results.push('PASS 3: Strict https codal.ir URL allowlist');

  // 4. Structured numeric extraction (missing values MUST stay null, never 0)
  const parsedFull = extractStructuredMetricsFromText(
    'گزارش فعالیت ماهانه دوره ۱ ماهه منتهی به ۱۴۰۵/۰۸/۳۰',
    'درآمد فروش ماهانه: ۱۲,۵۰۰,۰۰۰ میلیون ریال | تغییر نسبت به ماه قبل: 14.5% | سود هر سهم: 420 ریال'
  );
  assert.equal(parsedFull.monthlyRevenue, 12500000);
  assert.equal(parsedFull.revenueMomPct, 14.5);
  assert.equal(parsedFull.epsReported, 420);
  assert.equal(parsedFull.cumulativeRevenue, null);
  assert.equal(parsedFull.revenueYoyPct, null);
  const parsedEmpty = extractStructuredMetricsFromText('آگهی دعوت به مجمع عمومی عادی سالیانه', '');
  assert.equal(parsedEmpty.monthlyRevenue, null);
  assert.equal(parsedEmpty.epsReported, null);
  results.push('PASS 4: Numeric metric parsing preserves null for missing values');

  // 5. Verification logic against cached letters
  const verMap = verifyTickersAgainstCachedLetters({
    tickers: ['فولاد', 'فملی'],
    letters: [
      {
        id: 'cdl_777001',
        tracingNo: 777001,
        symbol: 'فولاد',
        title: 'گزارش فعالیت ماهانه',
        category: 'monthly_activity',
        publishedAtJalali: '1405/09/15 10:00:00',
        publishedAtIso: new Date().toISOString(),
        isAudited: false,
        hasPdf: true,
        hasExcel: true,
        codalUrl: 'https://codal.ir/Reports/Decision.aspx?LetterSerial=777001',
        dataOrigin: 'AUTOMATIC',
        freshness: 'ACTIVE',
        fetchedAt: new Date().toISOString(),
      },
    ],
    codalReachable: true,
  });
  assert.equal(verMap.get('فولاد')?.status, 'VERIFIED_FILING');
  assert.equal(verMap.get('فولاد')?.tracingNo, 777001);
  assert.equal(verMap.get('فملی')?.status, 'NO_RECENT_FILING');
  results.push('PASS 5: Ticker verification against cached filings');

  // 6. Real PostgreSQL idempotent UPSERT + MANUAL_CALIBRATION protection
  const testUserId = `codal_test_${Date.now()}`;
  const tracingNo = 987654321;
  try {
    const r1 = await upsertCodalMetricIdempotent({
      userId: testUserId,
      tracingNo,
      symbol: 'فولاد',
      category: 'monthly_activity',
      title: 'گزارش فعالیت ماهانه تستی',
      monthlyRevenue: 1000,
      revenueMomPct: 5,
      dataOrigin: 'AUTOMATIC',
    });
    assert.equal(r1, 'inserted');

    const r2 = await upsertCodalMetricIdempotent({
      userId: testUserId,
      tracingNo,
      symbol: 'فولاد',
      category: 'monthly_activity',
      title: 'گزارش فعالیت ماهانه تستی',
      monthlyRevenue: 1200,
      revenueMomPct: 7.5,
      dataOrigin: 'MANUAL_CALIBRATION',
    });
    assert.equal(r2, 'updated');

    const r3 = await upsertCodalMetricIdempotent({
      userId: testUserId,
      tracingNo,
      symbol: 'فولاد',
      category: 'monthly_activity',
      title: 'گزارش فعالیت ماهانه تستی',
      monthlyRevenue: 999999,
      revenueMomPct: 99,
      dataOrigin: 'AUTOMATIC',
    });
    assert.equal(r3, 'protected_manual');

    const rows = await db
      .select()
      .from(schema.codalLetterMetrics)
      .where(eq(schema.codalLetterMetrics.userId, testUserId));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].monthlyRevenue, 1200);
    assert.equal(rows[0].dataOrigin, 'MANUAL_CALIBRATION');
    results.push('PASS 6: SQL idempotent upsert & MANUAL_CALIBRATION protection');
  } finally {
    await db.delete(schema.users).where(eq(schema.users.uid, testUserId));
  }

  // 7. Live Codal network reachability probe (honest reporting, never fails suite on geo-block)
  const liveProbe = await fetchCodalLettersForSymbol('فولاد', { forceRefresh: true, maxLetters: 3 });
  results.push(
    liveProbe.ok
      ? `LIVE_CODAL_PROBE: REACHABLE (${liveProbe.letters.length} letters parsed)`
      : `LIVE_CODAL_PROBE: UNREACHABLE (${liveProbe.status}) — ${liveProbe.errorMessage}`
  );

  for (const line of results) console.log(line);
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('CODAL TEST FAILED:', err);
    process.exit(1);
  });
