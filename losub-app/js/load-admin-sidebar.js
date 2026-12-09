document.addEventListener("DOMContentLoaded", async () => {
    try {
        const placeholder = document.getElementById("adminSidebar");
        if (!placeholder) return;

        const response = await fetch("../components/admin-sidebar.html");
        if (!response.ok) throw new Error(`Couldn't load the admin sidebar (${response.status}).`);
        placeholder.innerHTML = await response.text();

        const user = await Losub.requireUser(["admin", "owner"]);
        if (!user) return;

        if (user.role === "owner") {
            const divider = document.getElementById("ownerDivider");
            if (divider) divider.style.display = "";
            document.querySelectorAll(".owner-only").forEach(el => { el.style.display = ""; });
        }

        const logoutBtn = document.getElementById("adminLogout");
        if (logoutBtn) {
            logoutBtn.addEventListener("click", async event => {
                event.preventDefault();
                try {
                    await Losub.signOut();
                    window.location.href = "/login";
                } catch (error) {
                    Losub.showError(error);
                }
            });
        }

        if (window.initAppShell) await window.initAppShell();
    } catch (error) {
        Losub.showError(error);
    }

});