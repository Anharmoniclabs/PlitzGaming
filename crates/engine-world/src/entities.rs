//! Stable entity handles for streamed objects. Removed generations cannot resolve again.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Entity {
    slot: u32,
    generation: u64,
}
struct Slot<T> {
    generation: u64,
    value: Option<T>,
}
pub struct Entities<T> {
    slots: Vec<Slot<T>>,
    free: Vec<u32>,
    capacity: usize,
}
impl<T> Entities<T> {
    pub fn with_capacity(capacity: usize) -> Self {
        Self {
            slots: Vec::new(),
            free: Vec::new(),
            capacity: capacity.min(u32::MAX as usize),
        }
    }
    pub fn insert(&mut self, value: T) -> Result<Entity, T> {
        if let Some(index) = self.free.pop() {
            let slot = &mut self.slots[index as usize];
            slot.value = Some(value);
            return Ok(Entity {
                slot: index,
                generation: slot.generation,
            });
        }
        if self.slots.len() == self.capacity {
            return Err(value);
        }
        let id = Entity {
            slot: self.slots.len() as u32,
            generation: 1,
        };
        self.slots.push(Slot {
            generation: 1,
            value: Some(value),
        });
        Ok(id)
    }
    pub fn get(&self, id: Entity) -> Option<&T> {
        self.slots
            .get(id.slot as usize)
            .filter(|s| s.generation == id.generation)?
            .value
            .as_ref()
    }
    pub fn replace(&mut self, id: Entity, value: T) -> Result<T, T> {
        if let Some(slot) = self.slots.get_mut(id.slot as usize) {
            if slot.generation == id.generation {
                if let Some(old) = slot.value.as_mut() {
                    return Ok(std::mem::replace(old, value));
                }
            }
        }
        Err(value)
    }
    pub fn remove(&mut self, id: Entity) -> Option<T> {
        let slot = self.slots.get_mut(id.slot as usize)?;
        if slot.generation != id.generation {
            return None;
        }
        let old = slot.value.take()?;
        if let Some(next) = slot.generation.checked_add(1) {
            slot.generation = next;
            self.free.push(id.slot);
        }
        Some(old)
    }
}
