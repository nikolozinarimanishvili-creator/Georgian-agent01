function doPost(e) {
  try {
    const body = JSON.parse((e.postData && e.postData.contents) || '{}');
    const expected = PropertiesService.getScriptProperties().getProperty('BOOKING_SECRET');
    if (!expected || body.secret !== expected) return json({ ok: false, error: 'Unauthorized' });

    const b = body.booking || {};
    const required = ['guest_name', 'phone', 'check_in', 'check_out', 'guests', 'room_type'];
    if (required.some((key) => b[key] === undefined || b[key] === null || String(b[key]).trim() === '')) {
      return json({ ok: false, error: 'Missing required booking details' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.check_in)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(b.check_out))) {
      return json({ ok: false, error: 'Dates must use YYYY-MM-DD' });
    }
    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    let sheet = spreadsheet.getSheetByName('Bookings');
    if (!sheet) sheet = spreadsheet.insertSheet('Bookings');
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(['Booking ID', 'Created at', 'Guest name', 'Phone', 'Check-in', 'Check-out', 'Guests', 'Room type', 'Notes', 'Status']);
      sheet.setFrozenRows(1);
    }
    const id = Utilities.getUuid();
    sheet.appendRow([id, new Date(), clean(b.guest_name), clean(b.phone), clean(b.check_in), clean(b.check_out), Number(b.guests), clean(b.room_type), clean(b.notes || ''), 'Pending confirmation']);
    return json({ ok: true, booking_id: id });
  } catch (error) {
    return json({ ok: false, error: 'Could not process booking' });
  }
}

function clean(value) {
  const text = String(value == null ? '' : value).trim();
  // Keep caller text from being interpreted as a spreadsheet formula.
  return /^[=+@-]/.test(text) ? "'" + text : text;
}

function json(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
