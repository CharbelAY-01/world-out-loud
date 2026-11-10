"""Localised answer phrases (English + French) and spoken-text formatting.

Speech itself is synthesised on the phone with the Web Speech API; the server only produces the exact,
short sentence to speak (no frame ids, scores or other technical content).
"""

from __future__ import annotations

import re

from app.services.retrieval.query_parser import FR_FEMININE, LABEL_FR

P: dict[str, dict[str, str]] = {
    "en": {
        "not_sure": "I'm not sure.",
        "no_memory": "I'm not sure. I haven't stored any clear views yet. Start the camera and point it around slowly.",
        "no_memory_live": "I'm not sure. I haven't stored a clear view yet. Hold the phone steady for a few seconds and ask again.",
        "no_text": "I'm not sure. I didn't see any readable text in the {scope}. Try pointing the camera at the text and holding it steady.",
        "text_confident": "{subject} says: “{text}”.",
        "named_text_not_found": "I'm not sure. I didn't see any text mentioning {words} in the {scope}.",
        "text_seen": "I saw a sign that reads “{text}”, {ago}.",
        "text_uncertain": "I'm not sure. It might say “{text}”, but the text is unclear. Try moving closer and holding the phone steady.",
        "subject_sign": "The sign",
        "subject_text": "The text",
        "seen": " I saw it {ago}.",
        "obj_found_now": "{article} {label} {verb} in the current view, {side}.",
        "obj_found_past": "I saw what looks like {article_l} {label} {ago}, {side} of the view.",
        "obj_not_found": "I'm not sure. I didn't see {article_l} {label} in the {scope}. That doesn't mean there isn't one; try panning the camera slowly.",
        "count": "I can see {n} {label_pl} in the {scope_short}.",
        "count_zero": "I'm not sure. I don't detect any {label_pl} in the {scope_short}.",
        "describe": "I can see {items}.",
        "describe_text": " There is text that reads: “{text}”.",
        "describe_nothing": "I'm not sure. I don't recognise any objects or text in the current view.",
        "no_current": "I'm not sure what is in front of you right now. My latest clear view is from {ago}.",
        "no_current_none": "I'm not sure what is in front of you right now. I don't have a clear recent view. Hold the camera steady and try again.",
        "quality_dark": " The image is dark, so I may be missing things.",
        "quality_blurry": " The image is a little blurry, so I may be missing things.",
        "identity": "I can't identify people. I can only tell you whether a person seems to be visible.",
        "person_visible": " A person seems to be visible.",
        "safety": "I can't make that judgement for you. Please rely on your cane, guide dog or someone you trust. I can only describe what the camera shows.",
        "emotion": "I don't guess how people feel.",
        "unsupported": "I'm not sure. I can only report text and objects that I detected, and they don't answer that question.",
        "scope_recent": "recent views",
        "scope_past": "earlier views",
        "scope_now": "current view",
        "scope_short_now": "current view",
        "scope_short_recent": "recent views",
        "and": "and",
        "left": "on the left side",
        "right": "on the right side",
        "center": "in the middle",
        "is_visible": "is visible",
        "seems_visible": "seems to be visible",
        "might_visible": "might be visible, but I'm not sure,",
        "proactive_door": "A door-like object may be visible ahead in the view. I can't tell if it is open or closed.",
        "proactive_text": "New readable text appeared: “{text}”.",
        "proactive_stairs": "Something that looks like stairs may be visible in the view.",
        "nav_disclaimer": "I can only tell you what the camera shows.",
        "nav_careful": "Careful: {what} straight ahead{dist}.",
        "nav_close_unknown": "Careful: something seems very close ahead.",
        "nav_ahead": "Ahead: {what}.",
        "nav_ahead_none": "I don't see anything large straight ahead, but I can miss walls, glass and low objects.",
        "nav_left": "On your left: {what}.",
        "nav_right": "On your right: {what}.",
        "nav_door_open": "The door looks open.",
        "nav_door_closed": "The door looks closed.",
        "nav_door_unknown": "I can't tell whether the door is open or closed.",
        "nav_door_word": "a door",
        "nav_hint_left": "Turn the phone a little to the left so I can see it all.",
        "nav_hint_right": "Turn the phone a little to the right so I can see it all.",
        "nav_hint_up": "Tilt the phone up a little so I can see it all.",
        "nav_hint_scan": "Turn the phone slowly left and right so I can see more.",
        "chat_hello": "Hello! I'm here and listening. Ask me what's around you, whether the way looks passable, or what a sign says.",
        "chat_how": "I'm doing well, thank you, and I'm ready to help. Ask me what's in front of you whenever you like.",
        "chat_thanks": "You're welcome. I'm still listening.",
        "chat_bye": "Goodbye! I'm still here and listening if you need me. Say pause or stop assistance to turn me off.",
        "chat_who": "I'm World Out Loud, your vision assistant. I describe what the camera sees, read signs, help you find your way, and I can call your helper.",
        "chat_can": "I can tell you what's in front of you, whether the way looks passable, read signs, remember what we passed, warn you about obstacles, and call your helper. Just ask.",
        "chat_time": "It's {h}:{m}.",
        "chat_date": "Today is {d}.",
        "obs_where_ahead": "ahead",
        "obs_where_left": "on your left",
        "obs_where_right": "on your right",
        "obs_careful": "Careful, something may be close {where}.",
        "obs_stop": "Stop! Something seems very close {where}.",
        "obs_careful_obj": "Careful: {what} {where}{dist}.",
        "obs_stop_obj": "Stop! {what} very close {where}.",
        "obs_avoid_left": "Step to your left, slowly.",
        "obs_avoid_right": "Step to your right, slowly.",
        "nav_door_closed_ahead": "The door ahead looks closed. To go through, move slowly and reach forward to find it.",
        "nav_go_side": "It looks blocked ahead. The {side} looks more open: move slowly that way and check with your cane.",
        "nav_stop": "It looks blocked. Stop, and check with your cane before you move.",
        "nav_partly": "It looks partly blocked ahead. Move slowly and check with your cane.",
        "nav_open_ahead": "It looks passable: the way ahead seems open in the camera view. Walk slowly and keep using your cane.",
        "nav_unclear": "I can't tell whether the way ahead is open. Move slowly and check with your cane.",
        "nav_crossing": "I can't judge traffic or crossing lights. Listen carefully, use your cane, or ask someone nearby.",
        "nav_dark": "It's too dark to see the way. Point the camera forward, or find more light, and ask again.",
        "nav_dark_note": "The picture is dark, so I may miss things.",
        "nav_blurry_note": "The picture is blurry, so I may miss things.",
        "nav_no_view": "I can't see right now. Hold the phone upright with the back camera facing forward, then ask again.",
        "nav_stale": "This is from a few seconds ago.",
        "nav_dist_lt1": ", less than a meter away",
        "nav_dist_m": ", about {m} {unit} away",
        "nav_unit_one": "meter",
        "nav_unit_many": "meters",
        "nav_side_left": "left side",
        "nav_side_right": "right side",
    },
    "fr": {
        "not_sure": "Je ne suis pas sûr.",
        "no_memory": "Je ne suis pas sûr. Je n'ai encore enregistré aucune vue nette. Démarrez la caméra et balayez lentement.",
        "no_memory_live": "Je ne suis pas sûr. Je n'ai pas encore enregistré de vue nette. Tenez le téléphone immobile quelques secondes et redemandez.",
        "no_text": "Je ne suis pas sûr. Je n'ai vu aucun texte lisible dans {scope}. Pointez la caméra vers le texte et tenez-la immobile.",
        "text_confident": "{subject} indique : « {text} ».",
        "named_text_not_found": "Je ne suis pas sûr. Je n'ai vu aucun texte mentionnant {words} dans {scope}.",
        "text_seen": "J'ai vu un panneau qui indique « {text} », {ago}.",
        "text_uncertain": "Je ne suis pas sûr. On dirait « {text} », mais le texte n'est pas net. Approchez-vous et tenez le téléphone immobile.",
        "subject_sign": "Le panneau",
        "subject_text": "Le texte",
        "seen": " Je l'ai vu {ago}.",
        "obj_found_now": "{article} {label} {verb} dans la vue actuelle, {side}.",
        "obj_found_past": "J'ai vu ce qui ressemble à {article_l} {label} {ago}, {side} de l'image.",
        "obj_not_found": "Je ne suis pas sûr. Je n'ai pas vu {article_neg} {label} dans {scope}. Cela ne veut pas dire qu'il n'y en a pas ; balayez lentement avec la caméra.",
        "count": "Je vois {n} {label_pl} dans la {scope_short}.",
        "count_zero": "Je ne suis pas sûr. Je ne détecte aucun(e) {label} dans la {scope_short}.",
        "describe": "Je vois {items}.",
        "describe_text": " Il y a un texte qui indique : « {text} ».",
        "describe_nothing": "Je ne suis pas sûr. Je ne reconnais aucun objet ni texte dans la vue actuelle.",
        "no_current": "Je ne suis pas sûr de ce qui est devant vous maintenant. Ma dernière vue nette date d'{ago}.",
        "no_current_none": "Je ne suis pas sûr de ce qui est devant vous maintenant. Je n'ai pas de vue récente nette. Tenez la caméra immobile et réessayez.",
        "quality_dark": " L'image est sombre, il se peut que je manque des choses.",
        "quality_blurry": " L'image est un peu floue, il se peut que je manque des choses.",
        "identity": "Je ne peux pas identifier les personnes. Je peux seulement dire si une personne semble visible.",
        "person_visible": " Une personne semble visible.",
        "safety": "Je ne peux pas en juger à votre place. Fiez-vous à votre canne, à votre chien-guide ou à une personne de confiance. Je peux seulement décrire ce que montre la caméra.",
        "emotion": "Je ne devine pas ce que les gens ressentent.",
        "unsupported": "Je ne suis pas sûr. Je ne peux décrire que les textes et objets détectés, et ils ne répondent pas à cette question.",
        "scope_recent": "les vues récentes",
        "scope_past": "les vues précédentes",
        "scope_now": "la vue actuelle",
        "scope_short_now": "vue actuelle",
        "scope_short_recent": "vue récente",
        "and": "et",
        "left": "du côté gauche",
        "right": "du côté droit",
        "center": "au centre",
        "is_visible": "est visible",
        "seems_visible": "semble visible",
        "might_visible": "est peut-être visible, mais je ne suis pas sûr,",
        "proactive_door": "Un objet qui ressemble à une porte est peut-être visible devant. Je ne peux pas dire si elle est ouverte ou fermée.",
        "proactive_text": "Un nouveau texte lisible est apparu : « {text} ».",
        "proactive_stairs": "Quelque chose qui ressemble à un escalier est peut-être visible.",
        "nav_disclaimer": "Je peux seulement vous dire ce que montre la caméra.",
        "nav_careful": "Attention : {what} juste devant vous{dist}.",
        "nav_close_unknown": "Attention : quelque chose semble très proche devant vous.",
        "nav_ahead": "Devant vous : {what}.",
        "nav_ahead_none": "Je ne vois rien de grand juste devant vous, mais je peux manquer les murs, les vitres et les objets bas.",
        "nav_left": "À votre gauche : {what}.",
        "nav_right": "À votre droite : {what}.",
        "nav_door_open": "La porte semble ouverte.",
        "nav_door_closed": "La porte semble fermée.",
        "nav_door_unknown": "Je ne peux pas dire si la porte est ouverte ou fermée.",
        "nav_door_word": "une porte",
        "nav_hint_left": "Tournez un peu le téléphone vers la gauche pour que je voie tout.",
        "nav_hint_right": "Tournez un peu le téléphone vers la droite pour que je voie tout.",
        "nav_hint_up": "Levez un peu le téléphone pour que je voie tout.",
        "nav_hint_scan": "Tournez lentement le téléphone à gauche et à droite pour que je voie plus.",
        "chat_hello": "Bonjour ! Je suis là et je vous écoute. Demandez-moi ce qu'il y a autour de vous, si le passage semble praticable, ou ce que dit un panneau.",
        "chat_how": "Je vais bien, merci, et je suis prêt à vous aider. Demandez-moi ce qu'il y a devant vous quand vous voulez.",
        "chat_thanks": "Avec plaisir. Je vous écoute toujours.",
        "chat_bye": "Au revoir ! Je suis toujours là et je vous écoute si besoin. Dites pause ou arrêtez l'assistance pour m'éteindre.",
        "chat_who": "Je suis World Out Loud, votre assistant visuel. Je décris ce que voit la caméra, je lis les panneaux, je vous aide à trouver votre chemin, et je peux appeler la personne qui vous aide.",
        "chat_can": "Je peux vous dire ce qu'il y a devant vous, si le passage semble praticable, lire les panneaux, me souvenir de ce que nous avons croisé, vous prévenir des obstacles et appeler la personne qui vous aide. Demandez simplement.",
        "chat_time": "Il est {h} h {m}.",
        "chat_date": "Nous sommes le {d}.",
        "obs_where_ahead": "devant vous",
        "obs_where_left": "à votre gauche",
        "obs_where_right": "à votre droite",
        "obs_careful": "Attention, quelque chose est peut-être proche {where}.",
        "obs_stop": "Stop ! Quelque chose semble très proche {where}.",
        "obs_careful_obj": "Attention : {what} {where}{dist}.",
        "obs_stop_obj": "Stop ! {what} très proche {where}.",
        "obs_avoid_left": "Décalez-vous vers la gauche, lentement.",
        "obs_avoid_right": "Décalez-vous vers la droite, lentement.",
        "nav_door_closed_ahead": "La porte devant vous semble fermée. Pour passer, avancez lentement et tendez la main pour la trouver.",
        "nav_go_side": "Cela semble bloqué devant vous. Le côté {side} semble plus dégagé : avancez lentement par là et vérifiez avec votre canne.",
        "nav_stop": "Cela semble bloqué. Arrêtez-vous et vérifiez avec votre canne avant d'avancer.",
        "nav_partly": "Cela semble en partie bloqué devant vous. Avancez lentement et vérifiez avec votre canne.",
        "nav_open_ahead": "Cela semble praticable : le passage devant semble ouvert sur l'image. Marchez lentement et gardez votre canne.",
        "nav_unclear": "Je ne peux pas dire si le passage devant est ouvert. Avancez lentement et vérifiez avec votre canne.",
        "nav_crossing": "Je ne peux pas juger la circulation ni les feux. Écoutez bien, utilisez votre canne, ou demandez à quelqu'un.",
        "nav_dark": "Il fait trop sombre pour voir le passage. Pointez la caméra devant vous, ou cherchez plus de lumière, puis redemandez.",
        "nav_dark_note": "L'image est sombre, je peux donc manquer des choses.",
        "nav_blurry_note": "L'image est floue, je peux donc manquer des choses.",
        "nav_no_view": "Je ne vois rien pour le moment. Tenez le téléphone droit, caméra arrière vers l'avant, puis redemandez.",
        "nav_stale": "Cette image date de quelques secondes.",
        "nav_dist_lt1": ", à moins d'un mètre",
        "nav_dist_m": ", à environ {m} {unit}",
        "nav_unit_one": "mètre",
        "nav_unit_many": "mètres",
        "nav_side_left": "gauche",
        "nav_side_right": "droit",
    },
}


def t(lang: str, key: str, **kw: object) -> str:
    table = P.get(lang, P["en"])
    return table.get(key, P["en"][key]).format(**kw)


def ago(lang: str, seconds: float) -> str:
    s = max(0, int(round(seconds)))
    if lang == "fr":
        if s < 8:
            return "à l'instant"
        if s < 60:
            return f"il y a {s} secondes"
        m = round(s / 60)
        if m < 60:
            return f"il y a environ {m} minute{'s' if m > 1 else ''}"
        h = round(s / 3600)
        return f"il y a environ {h} heure{'s' if h > 1 else ''}"
    if s < 8:
        return "just now"
    if s < 60:
        return f"{s} seconds ago"
    m = round(s / 60)
    if m < 60:
        return f"about {m} minute{'s' if m > 1 else ''} ago"
    h = round(s / 3600)
    return f"about {h} hour{'s' if h > 1 else ''} ago"


def ago_fr_noun(seconds: float) -> str:
    """FR phrase for "ma dernière vue date d'..." -> "il y a 3 minutes" works as "d'il y a"."""
    return ago("fr", seconds)


def label(lang: str, canonical: str) -> str:
    return LABEL_FR.get(canonical, canonical) if lang == "fr" else canonical


def plural(lang: str, canonical: str, n: int) -> str:
    word = label(lang, canonical)
    if n == 1:
        return word
    if lang == "fr":
        if word.endswith(("s", "x")):
            return word
        if word.endswith("eau"):
            return word + "x"
        return " ".join(w + "s" if i == 0 else w for i, w in enumerate(word.split(" ")))
    if word.endswith(("s", "sh", "ch")):
        return word + "es"
    if word == "person":
        return "people"
    if word.endswith("y") and word[-2:-1] not in "aeiou":
        return word[:-1] + "ies"
    return word + "s"


def article(lang: str, canonical: str, *, capital: bool = False, definite: bool = False) -> str:
    if lang == "fr":
        word = label("fr", canonical)
        fem = word in FR_FEMININE
        a = ("la" if fem else "le") if definite else ("une" if fem else "un")
        if definite and word[:1] in "aeéèiouh":
            a = "l'"
        return a.capitalize() if capital else a
    a = "the" if definite else ("an" if canonical[:1] in "aeiou" else "a")
    return a.capitalize() if capital else a


def count_phrase(lang: str, canonical: str, n: int) -> str:
    if n == 1:
        return f"{article(lang, canonical)} {label(lang, canonical)}"
    if lang == "fr":
        return f"{n} {plural(lang, canonical, n)}"
    return f"{n} {plural(lang, canonical, n)}"


def join_items(lang: str, items: list[str]) -> str:
    if not items:
        return ""
    if len(items) == 1:
        return items[0]
    return ", ".join(items[:-1]) + f" {t(lang, 'and')} " + items[-1]


def spoken(text: str) -> str:
    """Spoken form: drop typographic quote marks (screen readers read them inconsistently)."""
    s = re.sub(r"[“”«»\"]", "", text)
    return re.sub(r"\s+", " ", s.replace(" :", ":")).strip()
