async function loadComponent(id, file) {

    const element = document.getElementById(id);

    if (!element) return;

    const response = await fetch(file);
    if (!response.ok) throw new Error(`Couldn't load ${file} (${response.status}).`);

    element.innerHTML = await response.text();
}

document.addEventListener("DOMContentLoaded", async () => {
    try {
        await loadComponent("userSidebar", "../components/user-sidebar.html");
        await loadComponent("userTopbar", "../components/user-topbar.html");
        await window.initAppShell();
    } catch (error) {
        Losub.showError(error);
    }

});