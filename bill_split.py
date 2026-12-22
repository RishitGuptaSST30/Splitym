"""Validate reviewed bills and split them into the ledger's integer-paise shares."""

MAX_ITEMS = 100
MAX_PAISE = 2_147_483_647  # Fits existing PostgreSQL entry and share columns.
MAX_QUANTITY = 1_000_000_000  # Quantities in thousandths.
GST_FIELDS = ('cgst', 'sgst', 'igst')
CHARGE_FIELDS = ('other_tax', 'service_charge', 'packaging_charge', 'delivery_charge', 'other_charge')
SUMMARY_FIELDS = ('subtotal', *GST_FIELDS, *CHARGE_FIELDS, 'discount', 'rounding', 'payable')


class BillError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def integer(value, label, *, minimum=0, maximum=MAX_PAISE, optional=False):
    if value is None and optional:
        return None
    if type(value) is not int or not minimum <= value <= maximum:
        raise BillError(f'Enter a valid {label}.')
    return value


def apportion(amount, weights):
    """Allocate using largest remainders, with ties in input order."""
    basis = sum(weights)
    if not basis:
        weights = [1] * len(weights)
        basis = len(weights)
    parts = [divmod(amount * weight, basis) for weight in weights]
    result = [part for part, _ in parts]
    remainder = amount - sum(result)
    for index in sorted(range(len(parts)), key=lambda index: -parts[index][1])[:remainder]:
        result[index] += 1
    return result


def apportion_capped(amount, weights, limits):
    result = [min(part, limit) for part, limit in zip(apportion(amount, weights), limits)]
    remaining = amount - sum(result)
    if remaining:
        spare = [limit - part for limit, part in zip(limits, result)]
        result = [part + extra for part, extra in zip(result, apportion(remaining, spare))]
    return result


def review_bill(bill):
    if not isinstance(bill, dict) or bill.get('gst_mode') not in ('added', 'included'):
        raise BillError('Choose how GST is shown on the bill.')
    rows, summary = bill.get('items'), bill.get('summary')
    if not isinstance(rows, list) or not 1 <= len(rows) <= MAX_ITEMS:
        raise BillError(f'Enter between 1 and {MAX_ITEMS} bill items.')
    if not isinstance(summary, dict):
        raise BillError('Enter the bill summary.')

    included = bill['gst_mode'] == 'included'
    items = []
    for index, row in enumerate(rows, 1):
        name = row.get('name') if isinstance(row, dict) else None
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 160:
            raise BillError(f'Enter a name for item {index} (up to 160 characters).')
        quantity = integer(row.get('quantity'), f'quantity for item {index}', minimum=1, maximum=MAX_QUANTITY)
        integer(row.get('unit_price'), f'unit price for item {index}', optional=True)
        amount = integer(row.get('amount'), f'listed amount for item {index}')
        tax = integer(row.get('tax'), f'GST amount for item {index}', optional=True)
        if included and (tax or 0) > amount:
            raise BillError(f'Included GST exceeds the listed amount for item {index}.')
        items.append({'name': name.strip(), 'quantity': quantity, 'amount': amount, 'tax': tax})

    values = {key: integer(summary.get(key), key.replace('_', ' ') + ' amount',
                           minimum=-MAX_PAISE if key == 'rounding' else 0, optional=True)
              for key in SUMMARY_FIELDS}
    listed = [item['amount'] for item in items]
    listed_total = sum(listed)
    if values['subtotal'] is not None and values['subtotal'] != listed_total:
        raise BillError('The listed item amounts differ from the entered subtotal. Check both against the receipt.')
    explicit = [item['tax'] or 0 for item in items]
    printed_gst = sum(values[key] or 0 for key in GST_FIELDS)
    if any(values[key] is not None for key in GST_FIELDS) and printed_gst < sum(explicit):
        raise BillError('The bill’s GST total is lower than the GST entered on its items.')
    unallocated_gst = max(0, printed_gst - sum(explicit))
    charges = sum(values[key] or 0 for key in CHARGE_FIELDS)
    discount = values['discount'] or 0
    rounding = values['rounding'] or 0
    gst = sum(explicit) + unallocated_gst
    if included and gst > listed_total:
        raise BillError('Included GST exceeds the listed item subtotal.')
    gross = listed_total + (0 if included else gst) + charges
    if discount > gross:
        raise BillError('The discount exceeds the bill before rounding.')
    payable = gross - discount + rounding
    integer(payable, 'calculated payable amount', minimum=1)
    if values['payable'] is None or values['payable'] != payable:
        raise BillError('The calculated total must match the final payable amount printed on the bill.')

    # Item taxes are authoritative. Allocate any remaining GST to rows without
    # a GST figure where possible, using their pre-tax value.
    gst_weights = [amount if item['tax'] is None else 0 for amount, item in zip(listed, items)]
    if not sum(gst_weights):
        gst_weights = [amount - tax if included else amount for amount, tax in zip(listed, explicit)]
    if included:
        extra_gst = apportion_capped(unallocated_gst, gst_weights, [a - t for a, t in zip(listed, explicit)])
    else:
        extra_gst = apportion(unallocated_gst, gst_weights)
    line_gst = [tax + extra for tax, extra in zip(explicit, extra_gst)]
    base = [amount - tax if included else amount for amount, tax in zip(listed, line_gst)]
    weights = base if sum(base) else listed
    line_charges = [0] * len(items)
    for key in CHARGE_FIELDS:
        line_charges = [total + share for total, share in zip(line_charges, apportion(values[key] or 0, weights))]
    line_gross = [amount + tax + charge for amount, tax, charge in zip(base, line_gst, line_charges)]
    line_discount = apportion_capped(discount, weights, line_gross)
    if rounding < 0:
        line_rounding = [-share for share in apportion_capped(-rounding, weights, [
            amount - reduction for amount, reduction in zip(line_gross, line_discount)
        ])]
    else:
        line_rounding = apportion(rounding, weights)
    for index, item in enumerate(items):
        item.update(base=base[index], gst=line_gst[index], charges=line_charges[index],
                    discount=line_discount[index], rounding=line_rounding[index])
        item['total'] = line_gross[index] - line_discount[index] + line_rounding[index]
    return {'total': payable, 'items': items}


def split_bill(review, assignments, members):
    items = review['items']
    if not isinstance(assignments, list) or len(items) != len(assignments):
        raise BillError('Assign every bill item.')
    breakdown = {}
    for index, (item, assignment) in enumerate(zip(items, assignments), 1):
        mode = assignment.get('mode') if isinstance(assignment, dict) else None
        people = assignment.get('people') if mode in ('equal', 'quantity') else None
        if not isinstance(people, dict) or not people:
            raise BillError(f'Assign item {index} to at least one person.')
        if any(person not in members for person in people):
            raise BillError('Someone assigned to this bill is outside the group or has left.', 409)
        ordered = sorted(people, key=int)
        if mode == 'quantity':
            weights = [integer(people[person], f'assigned quantity for item {index}', minimum=1,
                               maximum=item['quantity']) for person in ordered]
            if sum(weights) != item['quantity']:
                raise BillError(f'Assign the full quantity for item {index}.')
        else:
            for person in ordered:
                integer(people[person], f'equal share selection for item {index}', minimum=1, maximum=1)
            weights = [1] * len(ordered)

        final = apportion(item['total'], weights)
        discount = apportion(item['discount'], weights)
        rounding_loss = apportion(max(0, -item['rounding']), weights)
        # Fix the final shares first so independent component rounding cannot
        # make an equally shared item differ by more than one paise.
        capacity = [net + reduction + loss for net, reduction, loss in zip(final, discount, rounding_loss)]
        parts = {}
        for key in ('gst', 'charges', 'rounding'):
            parts[key] = apportion_capped(max(0, item[key]), weights, capacity)
            capacity = [available - used for available, used in zip(capacity, parts[key])]
        parts['base'] = capacity
        parts['discount'] = discount
        parts['rounding'] = [gain - loss for gain, loss in zip(parts['rounding'], rounding_loss)]
        for position, person in enumerate(ordered):
            member = breakdown.setdefault(person, dict.fromkeys((*parts, 'total'), 0))
            for key, amounts in parts.items():
                member[key] += amounts[position]
            member['total'] = member['base'] + member['gst'] + member['charges'] - member['discount'] + member['rounding']
    if sum(member['total'] for member in breakdown.values()) != review['total']:
        raise BillError('The assigned shares do not reconcile with the bill.')
    return {'total': review['total'], 'members': breakdown}
