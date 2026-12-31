// ============================================================
//  HEADER AUTHENTICATION - header-auth.js
//  Jere afichaj lyen otantifikasyon nan header la
// ============================================================

(() => {
  const SUP_URL_HEADER = "https://letyferfjpxmstohvgcj.supabase.co";
  const SUP_KEY_HEADER = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxldHlmZXJmanB4bXN0b2h2Z2NqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzQyMjcwMDIsImV4cCI6MjA4OTgwMzAwMn0.Y5BVX8ewoEyiVfyy5AZRNXdn-phbhBWqwfYuWmSBjKg";

  window.supabaseAuth = window.supabase.createClient(SUP_URL_HEADER, SUP_KEY_HEADER);
})();

const supabaseAuth = window.supabaseAuth;

// Fonksyon pou verifie etat koneksyon an epi mete ajou header la
async function updateHeaderAuth() {
    const authLinks = document.getElementById('authLinks');
    const userInfo = document.getElementById('userInfo');
    const btnMerchantDash = document.getElementById('btn-merchant-dash');
    const navSellLink = document.getElementById('nav-sell-link');

    if (!authLinks || !userInfo) return;

    try {
        const { data: { session } } = await supabaseAuth.auth.getSession();

        if (session) {
            // Itilizatè konekte
            const { data: profile } = await supabaseAuth
                .from('profiles')
                .select('role, is_active_seller')
                .eq('id', session.user.id)
                .single();

            // Kache lyen login/signup
            authLinks.style.display = 'none';

            // Montre userInfo
            userInfo.style.display = 'flex';

            // Si se yon kliyan, pa montre okenn lyen kont la isit
            if (profile && profile.role === 'client') {
                if (btnMerchantDash) btnMerchantDash.style.display = 'none';
                if (navSellLink) navSellLink.style.display = 'none';
            }
            // Pending vendors can return to their application status page.
            else if (profile && profile.role === 'pending_seller') {
                if (btnMerchantDash) {
                    btnMerchantDash.style.display = 'flex';
                    btnMerchantDash.href = '/vendor-application-status.html';
                    btnMerchantDash.textContent = window.t ? window.t('nav.vendor_application') : '⏳ Aplikasyon';
                }
                if (navSellLink) navSellLink.style.display = 'none';
            }
            // Si se yon afilye, montre bouton tablodbò afilye a
            else if (profile && profile.role === 'affiliate') {
                if (btnMerchantDash) {
                    btnMerchantDash.style.display = 'flex';
                    btnMerchantDash.href = '/affiliate-dashboard.html';
                    btnMerchantDash.textContent = '📊 Affilié';
                }
                if (navSellLink) navSellLink.style.display = 'none';
            }
            else if (profile && profile.role === 'admin') {
                if (btnMerchantDash) {
                    btnMerchantDash.style.display = 'flex';
                    btnMerchantDash.href = '/dashboard.html';
                    btnMerchantDash.textContent = '📊 Dashboard';
                }
                if (navSellLink) navSellLink.style.display = profile.is_active_seller === true ? 'inline-block' : 'none';
            }
            // Si se yon vandè, montre bouton dashboard la epi lyen "Vann pa w"
            else if (profile && profile.role === 'seller' && profile.is_active_seller === true) {
                if (btnMerchantDash) {
                    btnMerchantDash.style.display = 'flex';
                    btnMerchantDash.href = '/dashboard.html';
                    btnMerchantDash.textContent = '📊 Dashboard';
                }
                if (navSellLink) navSellLink.style.display = 'inline-block';
            }
            else if (profile && profile.role === 'seller') {
                if (btnMerchantDash) {
                    btnMerchantDash.style.display = 'flex';
                    btnMerchantDash.href = '/vendor-application-status.html';
                    btnMerchantDash.textContent = window.t ? window.t('nav.vendor_application') : '⏳ Aplikasyon';
                }
                if (navSellLink) navSellLink.style.display = 'none';
            }
            // Si pa gen profile ou wòl pa defini, pa montre okenn bouton kont
            else {
                if (btnMerchantDash) btnMerchantDash.style.display = 'none';
                if (navSellLink) navSellLink.style.display = 'none';
            }
        } else {
            // Itilizatè pa konekte
            authLinks.style.display = 'flex';
            userInfo.style.display = 'none';
            if (navSellLink) navSellLink.style.display = 'none';
        }
    } catch (error) {
        console.error('Erè nan verifikasyon otantifikasyon:', error);
        // Nan ka erè, montre lyen login/signup pa defo
        authLinks.style.display = 'flex';
        userInfo.style.display = 'none';
        navSellLink.style.display = 'none';
        const menuSellLink = document.getElementById('menu-sell-link');
        if (menuSellLink) menuSellLink.style.display = 'none';
    }
}

// Fonksyon pou dekonekte
async function handleHeaderLogout() {
    try {
        await supabaseAuth.auth.signOut();
        // Rafrechi paj la
        window.location.reload();
    } catch (error) {
        console.error('Erè nan dekoneksyon:', error);
        alert('Erè nan dekoneksyon. Tanpri eseye ankò.');
    }
}

// Ekspoze fonksyon yo globalman
window.handleHeaderLogout = handleHeaderLogout;

// Mete ajou header la lè paj la chaje
document.addEventListener('DOMContentLoaded', () => {
    updateHeaderAuth();
});

// Ekoute chanjman nan etat otantifikasyon an
supabaseAuth.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') {
        updateHeaderAuth();
    }
});
