if (typeof currentLang === 'undefined') {
  window.currentLang = localStorage.getItem('bp_lang') || 'fr';
}

const aiConversationHistory = [];

function rememberAIConversation(role, content) {
    aiConversationHistory.push({ role, content: String(content || '').slice(0, 1200) });
    if (aiConversationHistory.length > 12) aiConversationHistory.splice(0, aiConversationHistory.length - 12);
}

function getAICategoryLabel(category) {
    const labels = {
        electronique: { fr: 'Électronique', ht: 'Elektwonik' },
        habillement: { fr: 'Mode et vêtements', ht: 'Mòd ak rad' },
        maison: { fr: 'Maison et bureau', ht: 'Kay ak biwo' },
        beaute: { fr: 'Beauté et cosmétiques', ht: 'Bote ak pwodui kosmetik' },
        epicerie: { fr: 'Épicerie et supermarché', ht: 'Episri ak makèt' },
        parfum: { fr: 'Parfum', ht: 'Pafen' },
        artisanat: { fr: 'Produits artisanaux', ht: 'Pwodui atizanal' }
    };
    const key = String(category || '').toLowerCase();
    return labels[key]?.[currentLang === 'fr' ? 'fr' : 'ht'] || String(category || '');
}

function getWelcomeMessage() {
    if (currentLang === 'fr') {
        return "Bonjour! Je suis **Piyay AI**, votre guide sur Boutique Piyay. Je peux vous aider à créer un compte, vendre, devenir affilié ou acheter. Choisissez un sujet ci-dessous ou dites-moi ce que vous voulez faire. 😊";
    }
    return "Bonjou! Mwen se **Piyay AI**, gid ou sou Boutique Piyay. Mwen ka ede w kreye kont, vann, vin afilye oswa achte. Chwazi yon sijè anba a oswa di m sa ou bezwen fè. 😊";
}

function addAIQuickReplies() {
    const body = document.getElementById('ai-chat-body');
    if (!body) return;

    const topics = currentLang === 'fr'
        ? [
            ['Créer un compte', 'Je suis nouveau, aide-moi à choisir comment commencer.'],
            ['Vendre', 'Je veux devenir vendeur, aide-moi à commencer.'],
            ['Devenir affilié', 'Je veux devenir affilié, aide-moi à commencer.'],
            ['Acheter', 'Je veux commencer à acheter, comment trouver un produit?']
        ]
        : [
            ['Kreye kont', 'Mwen nouvo, ede m chwazi kijan pou m kòmanse.'],
            ['Vin machann', 'Mwen vle vin machann, ede m kòmanse.'],
            ['Vin afilye', 'Mwen vle vin afilye, ede m kòmanse.'],
            ['Achte pwodwi', 'Mwen vle kòmanse achte sou sit la, kijan pou m jwenn pwodwi?']
        ];
    const replies = document.createElement('div');
    replies.className = 'ai-quick-replies';
    replies.setAttribute('role', 'group');
    replies.setAttribute('aria-label', currentLang === 'fr' ? 'Choisir un sujet' : 'Chwazi yon sijè');

    topics.forEach(([label, question]) => {
        const reply = document.createElement('button');
        reply.type = 'button';
        reply.className = 'ai-quick-reply';
        reply.textContent = label;
        reply.addEventListener('click', () => {
            replies.remove();
            const input = document.getElementById('ai-input');
            if (input) input.value = question;
            sendAIMessage();
        });
        replies.appendChild(reply);
    });

    body.appendChild(replies);
}

function toggleAIChat() {
    const box = document.getElementById('ai-chat-box');
    if (!box) return;
    const isVisible = box.style.display === 'flex';
    box.style.display = isVisible ? 'none' : 'flex';
    document.getElementById('ai-chat-launcher')?.setAttribute('aria-expanded', String(!isVisible));

    if (!isVisible) {
        currentLang = localStorage.getItem('bp_lang') || 'fr';
        if (document.getElementById('ai-chat-body').children.length === 0) {
            addAIMessage("assistant", getWelcomeMessage());
            addAIQuickReplies();
        }
    }
}

function appendFormattedText(container, text) {
    const parts = String(text || '').split(/(\*\*[^*]+\*\*)/g);
    parts.forEach((part) => {
        if (!part) return;
        if (part.startsWith('**') && part.endsWith('**')) {
            const strong = document.createElement('strong');
            strong.textContent = part.slice(2, -2);
            container.appendChild(strong);
            return;
        }
        container.appendChild(document.createTextNode(part));
    });
}

function addAIMessage(role, text, products = []) {
    const body = document.getElementById('ai-chat-body');
    if (!body) return;

    const message = document.createElement('div');
    message.className = `ai-message ai-message-${role}`;

    const bubble = document.createElement('div');
    bubble.className = `ai-bubble ai-bubble-${role}`;
    const messageText = String(text || '');
    const linkPattern = /(\/(?:signup\.html\?role=(?:seller|affiliate)&redirect=%2F(?:vendor-application-status|affiliate-dashboard)\.html|affiliate\.html|vendre\.html|login\.html|faq\.html|kontak\.html|account\.html)|https?:\/\/[^\s]+)/g;
    let textPosition = 0;
    for (const match of messageText.matchAll(linkPattern)) {
        appendFormattedText(bubble, messageText.slice(textPosition, match.index));
        const link = document.createElement('a');
        link.href = match[0];
        link.textContent = match[0];
        link.className = 'ai-chat-link';
        bubble.appendChild(link);
        textPosition = match.index + match[0].length;
    }
    appendFormattedText(bubble, messageText.slice(textPosition));
    message.appendChild(bubble);

    (Array.isArray(products) ? products : []).slice(0, 5).forEach((product) => {
        if (!product || !product.id || !product.title) return;
        const card = document.createElement('article');
        card.style.cssText = 'display:grid;grid-template-columns:76px 1fr;gap:12px;max-width:320px;width:100%;padding:10px;background:#fff;border:1px solid #dbe3e8;border-radius:8px;';

        const image = document.createElement('img');
        const imageUrl = String(product.image_url || '');
        if (imageUrl.startsWith('/') && !imageUrl.startsWith('//')) image.src = imageUrl;
        else {
            try {
                const parsedImage = new URL(imageUrl);
                if (parsedImage.protocol === 'https:') image.src = parsedImage.href;
            } catch { /* Invalid catalog image URL: keep the card text-only. */ }
        }
        image.alt = '';
        image.loading = 'lazy';
        image.style.cssText = 'width:76px;height:76px;object-fit:cover;border-radius:4px;background:#f1f5f9;';
        card.appendChild(image);

        const details = document.createElement('div');
        details.style.cssText = 'display:flex;flex-direction:column;align-items:flex-start;gap:5px;min-width:0;';
        const seller = document.createElement('span');
        seller.textContent = String(product.seller_name || 'Boutique Piyay');
        seller.style.cssText = 'font-size:11px;color:#536966;';
        const title = document.createElement('strong');
        title.textContent = String(product.title);
        title.style.cssText = 'font-size:13px;color:#172a2a;overflow-wrap:anywhere;';
        const category = document.createElement('span');
        category.textContent = getAICategoryLabel(product.category);
        category.style.cssText = 'font-size:11px;color:#536966;';
        const description = document.createElement('span');
        description.textContent = String(product.description || '').slice(0, 150);
        description.style.cssText = 'font-size:11px;color:#536966;';
        const price = document.createElement('span');
        const numericPrice = Number(product.price);
        price.textContent = `${new Intl.NumberFormat('fr-HT', { maximumFractionDigits: 2 }).format(numericPrice)} HTG`;
        price.style.cssText = 'font-weight:800;color:#be3f34;';
        const oldPriceValue = Number(product.old_price);
        const oldPrice = document.createElement('span');
        if (Number.isFinite(oldPriceValue) && oldPriceValue > numericPrice) {
            oldPrice.textContent = `${new Intl.NumberFormat('fr-HT', { maximumFractionDigits: 2 }).format(oldPriceValue)} HTG`;
            oldPrice.style.cssText = 'font-size:11px;color:#64748b;text-decoration:line-through;';
        }
        const stock = document.createElement('span');
        stock.textContent = currentLang === 'fr'
            ? `Stock actuel : ${Number(product.stock)}`
            : `Stok aktyèl: ${Number(product.stock)}`;
        stock.style.cssText = 'font-size:11px;color:#536966;';
        const link = document.createElement('a');
        link.href = `/pwodwi-machann.html?id=${encodeURIComponent(String(product.id))}`;
        link.textContent = currentLang === 'fr' ? 'Voir le produit' : 'Wè pwodwi a';
        link.style.cssText = 'color:#176a59;font-size:12px;font-weight:700;';
        details.append(seller, title);
        if (category.textContent) details.appendChild(category);
        if (description.textContent) details.appendChild(description);
        details.append(price);
        if (oldPrice.textContent) details.appendChild(oldPrice);
        details.append(stock, link);
        card.appendChild(details);
        message.appendChild(card);
    });

    body.appendChild(message);
    body.scrollTop = body.scrollHeight;
}

async function sendAIMessage() {
    const input = document.getElementById('ai-input');
    const body = document.getElementById('ai-chat-body');
    const button = document.querySelector('#ai-chat-box button[onclick="sendAIMessage()"]');
    const msg = input?.value.trim() || '';
    if (!msg || !body || window.aiRequestPending) return;

    input.value = '';
    addAIMessage('user', msg);
    const history = aiConversationHistory.slice(-8);
    rememberAIConversation('user', msg);

    const typing = document.createElement('div');
    typing.id = 'ai-typing';
    typing.className = 'ai-typing';
    typing.setAttribute('aria-label', currentLang === 'fr' ? 'Piyay AI écrit une réponse' : 'Piyay AI ap ekri yon repons');
    typing.innerHTML = '<span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span>';
    body.appendChild(typing);
    body.scrollTop = body.scrollHeight;
    window.aiRequestPending = true;
    if (button) button.disabled = true;

    try {
        const response = await fetch('/.netlify/functions/ai-chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: msg,
                lang: currentLang === 'fr' ? 'fr' : 'ht',
                history
            })
        });
        let data;
        try {
            data = await response.json();
        } catch {
            throw new Error(`Piyay AI endpoint returned non-JSON response (HTTP ${response.status})`);
        }
        if (!response.ok) {
            throw new Error(`Piyay AI endpoint returned HTTP ${response.status}: ${data.error || 'request failed'}`);
        }
        if (typeof data.reply !== 'string' || !data.reply.trim()) throw new Error('AI reply was empty');
        const productContext = (Array.isArray(data.products) ? data.products : [])
            .map((product) => `${product.title} | ${product.price} HTG | ${product.category} | stock ${product.stock}`)
            .join('\n');
        rememberAIConversation('assistant', [data.reply, productContext].filter(Boolean).join('\n'));
        addAIMessage('assistant', data.reply, data.products);
    } catch (error) {
        console.error('Piyay AI request failed:', error);
        const fallback = currentLang === 'fr'
            ? 'L’assistant rencontre un problème de connexion pour le moment. Contactez Boutique Piyay sur WhatsApp au +509 4886-8964.'
            : 'Asistan an pa ka konekte pou reponn kounye a. Kontakte Boutique Piyay sou WhatsApp nan +509 4886-8964.';
        rememberAIConversation('assistant', fallback);
        addAIMessage('assistant', fallback);
    } finally {
        typing.remove();
        window.aiRequestPending = false;
        if (button) button.disabled = false;
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const inp = document.getElementById('ai-input');
    if (inp) {
        inp.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                sendAIMessage();
            }
        });
    }
});
