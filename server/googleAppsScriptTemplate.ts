export const APPS_SCRIPT_TEMPLATE = `/**
 * Google Apps Script — ระบบบริหารจัดการโครงการ (เชื่อมต่อ Google Sheets & Google Drive อัตโนมัติ ไม่ต้องล็อกอิน Google Account)
 *
 * วิธีใช้งานครั้งแรก / อัปเดตสคริปต์:
 * 1. เปิด https://script.google.com แล้วเปิดโปรเจกต์ Apps Script เดิม (หรือสร้าง New Project)
 * 2. วางโค้ดนี้ทั้งหมดลงในไฟล์ Code.gs แล้วกด Save
 * 3. เลือกฟังก์ชัน "setupAutoSheetAndDrive" ด้านบน แล้วกด Run (อนุญาตสิทธิ์ครั้งเดียว)
 *    -> ระบบจะผูกกับ Google Sheet ID: 1nhWxd5HF1lJZQgKjkdWD3_vBCQoaJ3XEDzZossSK-N8 และสร้างแท็บ ProjectStatuses ให้อัตโนมัติ (11 แท็บ)
 * 4. กด Deploy > Manage deployments > แก้ไข (ไอคอนดินสอ) > เลือก New version > Deploy
 *    (หรือ Deploy > New deployment > Web app, Execute as: Me, Who has access: Anyone)
 */

var DEFAULT_SHEET_ID = '1nhWxd5HF1lJZQgKjkdWD3_vBCQoaJ3XEDzZossSK-N8';

var SHEET_TABS = [
  'Settings',
  'Users',
  'Departments',
  'Projects',
  'Activities',
  'Expenses',
  'Progress',
  'Reports',
  'Files',
  'Logs',
  'ProjectStatuses',
];

var PROJECT_STATUSES_HEADERS = [
  'statusId',
  'itemOrder',
  'fiscalYear',
  'linkedProjectId',
  'planProjectActivity',
  'unit',
  'target',
  'budget',
  'implementingUnit',
  'q1',
  'q2',
  'q3',
  'q4',
  'approvalDate',
  'approvalStatus',
  'isLoan',
  'isProcurement',
  'isHiredOperation',
  'isActivityCompleted',
  'refundRemaining',
  'refundBudget',
  'recordedInBpm',
  'notes',
  'createdAt',
  'updatedAt',
  'createdBy',
  'updatedBy',
  'linkedActivityId',
  'subActivityName',
  'subActivitiesJson',
];

function setupAutoSheetAndDrive(overrideSheetId, overrideFolderId) {
  var props = PropertiesService.getScriptProperties();
  var folderId = String(overrideFolderId || '').trim() || props.getProperty('FOLDER_ID') || '';
  var sheetId = String(overrideSheetId || '').trim() || props.getProperty('SHEET_ID') || DEFAULT_SHEET_ID;

  var folder = null;
  if (folderId) {
    try {
      folder = DriveApp.getFolderById(folderId);
      if (folder.isTrashed()) folder = null;
    } catch (e) {
      folder = null;
    }
  }
  if (!folder) {
    folder = DriveApp.createFolder('ระบบบริหารจัดการโครงการ - คลังเอกสาร');
    folderId = folder.getId();
  }
  props.setProperty('FOLDER_ID', folderId);

  var ss = null;
  if (sheetId) {
    try {
      ss = SpreadsheetApp.openById(sheetId);
    } catch (e) {
      ss = null;
    }
  }
  if (!ss) {
    ss = SpreadsheetApp.create('ฐานข้อมูล_ระบบบริหารจัดการโครงการ');
    sheetId = ss.getId();
    try {
      var ssFile = DriveApp.getFileById(sheetId);
      folder.addFile(ssFile);
      DriveApp.getRootFolder().removeFile(ssFile);
    } catch (e) {}
  }
  props.setProperty('SHEET_ID', sheetId);

  ensureAllTabs_(ss);

  Logger.log('SHEET_ID=' + sheetId);
  Logger.log('SHEET_URL=' + ss.getUrl());
  Logger.log('FOLDER_ID=' + folderId);
  Logger.log('FOLDER_URL=' + folder.getUrl());

  return {
    sheetId: sheetId,
    sheetUrl: ss.getUrl(),
    folderId: folderId,
    folderUrl: folder.getUrl(),
  };
}

function ensureAllTabs_(ss) {
  var defaultSheet = ss.getSheetByName('Sheet1') || ss.getSheetByName('แผ่น1');
  for (var i = 0; i < SHEET_TABS.length; i++) {
    var name = SHEET_TABS[i];
    var tab = ss.getSheetByName(name);
    if (!tab) {
      tab = ss.insertSheet(name);
    }
    tab.setFrozenRows(1);
    if (name === 'ProjectStatuses' && tab.getLastRow() === 0) {
      var headerRange = tab.getRange(1, 1, 1, PROJECT_STATUSES_HEADERS.length);
      headerRange.setValues([PROJECT_STATUSES_HEADERS]);
      headerRange.setFontWeight('bold');
    }
  }
  if (defaultSheet && ss.getSheets().length > SHEET_TABS.length) {
    try {
      ss.deleteSheet(defaultSheet);
    } catch (e) {}
  }
}

function ensureHierarchyFolder_(rootFolderId, folderPath) {
  var current = DriveApp.getFolderById(rootFolderId);
  var parts = String(folderPath || '')
    .split('/')
    .map(function (s) { return s.trim(); })
    .filter(Boolean);

  for (var i = 0; i < parts.length; i++) {
    var name = parts[i];
    var iter = current.getFoldersByName(name);
    if (iter.hasNext()) {
      current = iter.next();
    } else {
      current = current.createFolder(name);
    }
  }
  return current;
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  var props = PropertiesService.getScriptProperties();
  var sheetId = props.getProperty('SHEET_ID') || DEFAULT_SHEET_ID;
  var hasProjectStatusesTab = false;
  try {
    if (sheetId) {
      var ss = SpreadsheetApp.openById(sheetId);
      hasProjectStatusesTab = Boolean(ss.getSheetByName('ProjectStatuses'));
    }
  } catch (e) {}
  return jsonOut_({
    success: true,
    message: 'Google Apps Script Bridge พร้อมใช้งาน',
    version: '11-tabs-project-statuses',
    sheetId: sheetId,
    folderId: props.getProperty('FOLDER_ID') || '',
    hasProjectStatusesTab: hasProjectStatusesTab,
  });
}

function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var expectedSecret = PropertiesService.getScriptProperties().getProperty('SYNC_SECRET') || '';
    if (expectedSecret && body.secret !== expectedSecret) {
      return jsonOut_({ success: false, message: 'รหัสยืนยัน SYNC_SECRET ไม่ถูกต้อง' });
    }

    var action = body.action || '';
    var info = setupAutoSheetAndDrive(body.sheetId, body.folderId);
    var ss = SpreadsheetApp.openById(info.sheetId);

    if (action === 'provision') {
      return jsonOut_({
        success: true,
        sheetId: info.sheetId,
        sheetUrl: info.sheetUrl,
        folderId: info.folderId,
        folderUrl: info.folderUrl,
        hasProjectStatusesTab: Boolean(ss.getSheetByName('ProjectStatuses')),
      });
    }

    if (action === 'inspect') {
      var settingsSheet = ss.getSheetByName('Settings');
      var projectsSheet = ss.getSheetByName('Projects');
      var projectStatusesSheet = ss.getSheetByName('ProjectStatuses');
      return jsonOut_({
        success: true,
        sheetId: info.sheetId,
        sheetUrl: info.sheetUrl,
        folderId: info.folderId,
        folderUrl: info.folderUrl,
        settingsRows: settingsSheet ? settingsSheet.getDataRange().getValues() : [],
        projectsRows: projectsSheet ? projectsSheet.getDataRange().getValues() : [],
        projectStatusesRows: projectStatusesSheet ? projectStatusesSheet.getDataRange().getValues() : [],
        hasProjectStatusesTab: Boolean(projectStatusesSheet),
      });
    }

    if (action === 'sync') {
      var tables = body.tables || {};
      var syncedMap = {};
      for (var i = 0; i < SHEET_TABS.length; i++) {
        var tabName = SHEET_TABS[i];
        syncedMap[tabName] = true;
        var rows = tables[tabName];
        if (!rows || !rows.length) {
          if (tabName === 'ProjectStatuses') {
            rows = [PROJECT_STATUSES_HEADERS];
          } else {
            continue;
          }
        }
        var sheet = ss.getSheetByName(tabName);
        if (!sheet) {
          sheet = ss.insertSheet(tabName);
          sheet.setFrozenRows(1);
        }
        sheet.clearContents();
        sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
      }
      for (var extraTab in tables) {
        if (!Object.prototype.hasOwnProperty.call(tables, extraTab) || syncedMap[extraTab]) continue;
        var extraRows = tables[extraTab];
        if (!extraRows || !extraRows.length) continue;
        var extraSheet = ss.getSheetByName(extraTab);
        if (!extraSheet) {
          extraSheet = ss.insertSheet(extraTab);
          extraSheet.setFrozenRows(1);
        }
        extraSheet.clearContents();
        extraSheet.getRange(1, 1, extraRows.length, extraRows[0].length).setValues(extraRows);
      }
      return jsonOut_({
        success: true,
        sheetId: info.sheetId,
        sheetUrl: info.sheetUrl,
        folderId: info.folderId,
        folderUrl: info.folderUrl,
        hasProjectStatusesTab: Boolean(ss.getSheetByName('ProjectStatuses')),
      });
    }

    if (action === 'import') {
      var resultTables = {};
      for (var j = 0; j < SHEET_TABS.length; j++) {
        var t = SHEET_TABS[j];
        var sh = ss.getSheetByName(t);
        resultTables[t] = sh ? sh.getDataRange().getValues() : [];
      }
      return jsonOut_({
        success: true,
        sheetId: info.sheetId,
        sheetUrl: info.sheetUrl,
        folderId: info.folderId,
        folderUrl: info.folderUrl,
        tables: resultTables,
      });
    }

    if (action === 'uploadFile') {
      var targetFolder = ensureHierarchyFolder_(info.folderId, body.folderPath || 'ทั่วไป');
      var bytes = Utilities.base64Decode(body.base64 || '');
      var blob = Utilities.newBlob(bytes, body.mimeType || 'application/octet-stream', body.fileName || 'file');
      var createdFile = targetFolder.createFile(blob);
      return jsonOut_({
        success: true,
        driveFileId: createdFile.getId(),
        driveWebViewLink: createdFile.getUrl(),
        driveFolderId: targetFolder.getId(),
      });
    }

    if (action === 'downloadFile') {
      var file = DriveApp.getFileById(body.driveFileId);
      return jsonOut_({
        success: true,
        base64: Utilities.base64Encode(file.getBlob().getBytes()),
        mimeType: file.getMimeType(),
      });
    }

    if (action === 'trashFile') {
      DriveApp.getFileById(body.driveFileId).setTrashed(true);
      return jsonOut_({ success: true });
    }

    return jsonOut_({ success: false, message: 'ไม่รู้จัก action: ' + action });
  } catch (err) {
    return jsonOut_({
      success: false,
      message: err && err.message ? err.message : String(err),
    });
  }
}
`;
