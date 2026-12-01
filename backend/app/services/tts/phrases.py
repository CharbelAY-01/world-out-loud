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
        "obj_with_text_now": "{article} {label} with a sign that reads “{text}” is in the current view.",
        "obj_with_text_past": "I saw {article_l} {label} with a sign that reads “{text}”, {ago}.",
        "named_obj_not_found": "I'm not sure. I didn't see {article_l} {label} marked “{words}” in the {scope}.",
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
        "nav_disclaimer": "Camera view only.",
        "nav_careful": "Careful: {what} ahead{dist}.",
        "nav_close_unknown": "Careful: something very close ahead.",
        "nav_ahead": "Ahead: {what}.",
        "nav_ahead_none": "No large object detected ahead.",
        "nav_left": "On your left: {what}.",
        "nav_right": "On your right: {what}.",
        "nav_door_open": "Door looks open.",
        "nav_door_closed": "Door looks closed.",
        "nav_door_unknown": "Can't tell if the door is open.",
        "nav_door_word": "a door",
        "nav_hint_left": "Turn the phone slightly left.",
        "nav_hint_right": "Turn the phone slightly right.",
        "nav_hint_up": "Tilt the phone up slightly.",
        "nav_hint_scan": "Scan slowly left and right.",
        "chat_hello": "Hello. Ask me anything.",
        "chat_how": "Fine, thanks. Ready when you are.",
        "chat_thanks": "You're welcome.",
        "chat_bye": "Bye. Say pause to stop listening.",
        "chat_who": "World Out Loud: I describe what the camera sees, read signs, check the way and call your helper.",
        "chat_can": "I describe your surroundings, read signs, check the way, recall what we passed, warn of obstacles and call your helper.",
        "chat_time": "It's {h}:{m}.",
        "chat_date": "Today is {d}.",
        "obs_where_ahead": "ahead",
        "obs_where_left": "on your left",
        "obs_where_right": "on your right",
        "obs_careful": "Careful: something {where}{dist}.",
        "obs_stop": "Stop! Something very close {where}.",
        "obs_careful_obj": "Careful: {what} {where}{dist}.",
        "obs_stop_obj": "Stop! {what} very close {where}.",
        "obs_avoid_left": "Step left.",
        "obs_avoid_right": "Step right.",
        "nav_door_closed_ahead": "The door looks closed; reach forward to find it.",
        "nav_go_side": "Blocked ahead; the {side} looks more open.",
        "nav_stop": "Blocked ahead. Stop.",
        "nav_partly": "Partly blocked ahead. Go slowly.",
        "nav_open_ahead": "Looks passable. Go slowly.",
        "nav_unclear": "Way ahead unclear. Go slowly.",
        "nav_crossing": "I can't judge traffic or lights. Ask someone nearby.",
        "driving_parking_area": "This looks like a parking area: cars may be moving here.",
        "driving_note": "I describe what the camera sees for someone on foot; I can't advise on driving or parking.",
        "nav_dark": "Too dark to see. Find more light, or point the camera forward.",
        "nav_dark_note": "Dark picture: I may miss things.",
        "nav_blurry_note": "Blurry picture: I may miss things.",
        "nav_no_view": "No camera view. Hold the phone upright, back camera forward.",
        "nav_stale": "View is a few seconds old.",
        "cam_dark": "Camera covered or too dark.",
        "nav_dist_lt1": ", less than a meter away",
        "nav_dist_m": ", about {m} {unit}",
        "nav_width_cm": ", {n} centimeters wide",
        "nav_width_m": ", {m} meters wide",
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
        "obj_with_text_now": "{article} {label} avec un panneau qui indique « {text} » est dans la vue actuelle.",
        "obj_with_text_past": "J'ai vu {article_l} {label} avec un panneau qui indique « {text} », {ago}.",
        "named_obj_not_found": "Je ne suis pas sûr. Je n'ai rien vu portant « {words} » dans {scope}.",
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
        "nav_disclaimer": "D'après la caméra seulement.",
        "nav_careful": "Attention : {what} devant vous{dist}.",
        "nav_close_unknown": "Attention : quelque chose de très proche devant vous.",
        "nav_ahead": "Devant vous : {what}.",
        "nav_ahead_none": "Aucun grand objet détecté devant vous.",
        "nav_left": "À votre gauche : {what}.",
        "nav_right": "À votre droite : {what}.",
        "nav_door_open": "La porte semble ouverte.",
        "nav_door_closed": "La porte semble fermée.",
        "nav_door_unknown": "Je ne sais pas si la porte est ouverte.",
        "nav_door_word": "une porte",
        "nav_hint_left": "Tournez un peu le téléphone à gauche.",
        "nav_hint_right": "Tournez un peu le téléphone à droite.",
        "nav_hint_up": "Levez un peu le téléphone.",
        "nav_hint_scan": "Balayez lentement à gauche et à droite.",
        "chat_hello": "Bonjour. Posez votre question.",
        "chat_how": "Bien, merci. Je suis prêt.",
        "chat_thanks": "Avec plaisir.",
        "chat_bye": "Au revoir. Dites pause pour arrêter l'écoute.",
        "chat_who": "World Out Loud : je décris ce que voit la caméra, je lis les panneaux, je vérifie le passage et j'appelle la personne qui vous aide.",
        "chat_can": "Je décris les alentours, je lis les panneaux, je vérifie le passage, je me souviens de ce que nous avons croisé, je signale les obstacles et j'appelle la personne qui vous aide.",
        "chat_time": "Il est {h} h {m}.",
        "chat_date": "Nous sommes le {d}.",
        "obs_where_ahead": "devant vous",
        "obs_where_left": "à votre gauche",
        "obs_where_right": "à votre droite",
        "obs_careful": "Attention : quelque chose {where}{dist}.",
        "obs_stop": "Stop ! Quelque chose de très proche {where}.",
        "obs_careful_obj": "Attention : {what} {where}{dist}.",
        "obs_stop_obj": "Stop ! {what} très proche {where}.",
        "obs_avoid_left": "Écartez-vous à gauche.",
        "obs_avoid_right": "Écartez-vous à droite.",
        "nav_door_closed_ahead": "La porte semble fermée ; tendez la main pour la trouver.",
        "nav_go_side": "Bloqué devant vous ; le côté {side} semble plus dégagé.",
        "nav_stop": "Bloqué devant vous. Arrêtez-vous.",
        "nav_partly": "Partiellement bloqué devant vous. Avancez lentement.",
        "nav_open_ahead": "Le passage semble praticable. Avancez lentement.",
        "nav_unclear": "Passage incertain devant vous. Avancez lentement.",
        "nav_crossing": "Je ne peux pas juger la circulation ni les feux. Demandez à quelqu'un.",
        "driving_parking_area": "Cela ressemble à un parking : des voitures peuvent circuler ici.",
        "driving_note": "Je décris ce que voit la caméra pour une personne à pied ; je ne conseille pas sur la conduite ni le stationnement.",
        "nav_dark": "Trop sombre pour voir. Cherchez plus de lumière, ou pointez la caméra devant vous.",
        "nav_dark_note": "Image sombre : je peux manquer des choses.",
        "nav_blurry_note": "Image floue : je peux manquer des choses.",
        "nav_no_view": "Pas d'image. Tenez le téléphone droit, caméra arrière vers l'avant.",
        "nav_stale": "L'image date de quelques secondes.",
        "cam_dark": "Caméra couverte ou trop sombre.",
        "nav_dist_lt1": ", à moins d'un mètre",
        "nav_dist_m": ", à environ {m} {unit}",
        "nav_width_cm": ", {n} centimètres de large",
        "nav_width_m": ", {m} mètres de large",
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
