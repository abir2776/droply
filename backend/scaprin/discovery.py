import math

from .http import ApiError, api, limit
from .models import Counter

EARTH_KM = 6371.0088
RADIUS_KM = 5


def coordinates(latitude, longitude):
    if type(latitude) not in (float, int) or type(longitude) not in (float, int) or not (
        -90 <= latitude <= 90 and -180 <= longitude <= 180
    ):
        raise ApiError(400, "The device returned an invalid location.")
    return round(latitude, 5), round(longitude, 5)


@api("POST")
def nearby(request):
    from .http import payload
    from .queue import counter_info

    limit(request, "nearby", 30)
    data = payload(request)
    lat, lng = coordinates(data.get("latitude"), data.get("longitude"))
    latitude_band = math.degrees(RADIUS_KM / EARTH_KM)
    results = []
    for shop in Counter.objects.filter(kind="shop", latitude__range=(lat - latitude_band, lat + latitude_band)):
        if shop.longitude is None:
            continue
        dlat, dlng = math.radians(shop.latitude - lat), math.radians(shop.longitude - lng)
        haversine = math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat)) * math.cos(math.radians(shop.latitude)) * math.sin(dlng / 2) ** 2
        distance = EARTH_KM * 2 * math.asin(min(1, math.sqrt(haversine)))
        if distance <= RADIUS_KM:
            results.append((distance, shop))
    results.sort(key=lambda item: (item[0], item[1].code))
    return [{**counter_info(shop), "distance": round(distance, 2)} for distance, shop in results[:50]]
