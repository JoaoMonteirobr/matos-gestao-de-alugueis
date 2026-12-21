(() => {
  "use strict";
  const name = "Supervisor Matos";
  const authorized = () => typeof session !== "undefined" && session?.access_token &&
    currentRole === "admin" && matosIsSuperAdmin === true;
  const previousMenu = matosMenuForRole;
  matosMenuForRole = function(role, superadmin) {
    const items = previousMenu(role, superadmin).filter(item => item !== name);
    if (role === "admin" && superadmin === true) {
      const dashboard = items.indexOf("Dashboard");
      items.splice(dashboard < 0 ? 0 : dashboard + 1, 0, name);
    }
    return items;
  };
  window.matosMenuForRole = matosMenuForRole;
  const previousIcon = navIcon;
  navIcon = function(item) { return item === name ? "◈" : previousIcon(item); };
  window.navIcon = navIcon;
  const previousLoad = load;
  load = async function() {
    if (page !== name) return previousLoad.apply(this, arguments);
    const content = document.getElementById("content");
    if (!content) return;
    if (!authorized()) {
      content.replaceChildren();
      goQuick("Dashboard");
      return;
    }
    content.innerHTML = '<div class="matos-supervisor-workspace"><div id="matos-supervisor-overview"></div><div id="matos-supervisor-financeiro"></div><div id="matos-supervisor-especialistas"></div></div>';
  };
  window.load = load;
})();
