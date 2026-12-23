/**
 * Time zones a venue can be in: IANA region names such as "Europe/Paris". A fixed offset, an abbreviation or UTC is not
 * a place and would hide the clock changes, so none of them is accepted (the sales reader refuses them too).
 * The database checks the exact name again, against its own list (0179, setup_internal.known_time_zone).
 */
export const TIME_ZONE_NAME = /^(?!Etc\/)[A-Z][A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){1,2}$/;
