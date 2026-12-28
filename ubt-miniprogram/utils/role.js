const STAFF_ROLE = 'staff';

function isStaffUser(user) {
  return !!(user && user.role === STAFF_ROLE);
}

function isStaffCapabilities(capabilities) {
  return !!(capabilities && capabilities.isStaff === true);
}

function isStaff(user, capabilities) {
  return isStaffUser(user) || isStaffCapabilities(capabilities);
}

function cachedUser() {
  try {
    return wx.getStorageSync('appUser') || null;
  } catch (e) {
    return null;
  }
}

function currentUser() {
  try {
    const app = getApp();
    if (app && app.globalData && app.globalData.user) return app.globalData.user;
  } catch (e) { /* ignore */ }
  return cachedUser();
}

function isStaffNow() {
  return isStaffUser(currentUser());
}

function guardStaffPage(page) {
  if (isStaffNow()) return true;
  if (page && typeof page.setData === 'function') {
    try { page.setData({ forbidden: true, loading: false }); } catch (e) { /* ignore */ }
  }
  return false;
}

module.exports = {
  STAFF_ROLE,
  isStaffUser,
  isStaffCapabilities,
  isStaff,
  cachedUser,
  currentUser,
  isStaffNow,
  guardStaffPage,
};
